import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { ZipFile } from 'yazl';
import { PetLibrary } from '../src/main/pet-library';

const builtin = path.resolve('build/pets/folio');
const manifest = { id: 'Test_Pet', displayName: 'Test pet', description: 'Reads along', spritesheetPath: 'atlas.WEBP' };
const manifestText = JSON.stringify(manifest, null, 4) + '\n';
const folio = path.join(builtin, 'spritesheet.webp');

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(process.cwd(), '.pet-library-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const codexHome = path.join(root, 'codex'), userData = path.join(root, 'profile'), codex = path.join(codexHome, 'pets');
  await mkdir(codex, { recursive: true });
  return { root, codex, userData, library: new PetLibrary({ builtinDir: builtin, codexHome, userData, tempDir: root }) };
}

async function writePet(dir: string, text: string, sheet?: string) {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'pet.json'), text);
  if (sheet) await copyFile(folio, path.join(dir, sheet));
}

function png() {
  const bytes = Buffer.alloc(33);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12);
  bytes.writeUInt32BE(1536, 16);
  bytes.writeUInt32BE(2288, 20);
  return bytes;
}

async function writeZip(file: string, files: [string, Buffer][], renamed?: [string, string]) {
  const zip = new ZipFile();
  for (const [name, bytes] of files) zip.addBuffer(bytes, name);
  zip.end();
  const chunks: Buffer[] = [];
  for await (const chunk of zip.outputStream) chunks.push(Buffer.from(chunk));
  const bytes = Buffer.concat(chunks);
  if (renamed) {
    const [before, after] = renamed.map(name => Buffer.from(name));
    assert.equal(before.length, after.length);
    let occurrences = 0;
    for (let offset = bytes.indexOf(before); offset >= 0; offset = bytes.indexOf(before, offset + before.length)) {
      after.copy(bytes, offset);
      occurrences++;
    }
    assert.equal(occurrences, 2);
  }
  await writeFile(file, bytes);
}

test('scans Codex pets with permissive metadata, safe filenames and validated image URLs', async t => {
  const { root, codex, library } = await fixture(t);
  await writePet(path.join(codex, 'test pet'), manifestText, manifest.spritesheetPath);
  await writePet(path.join(codex, 'legacy'), JSON.stringify({ name: ' Legacy ', description: 'x'.repeat(220) }));
  await writeFile(path.join(codex, 'legacy', 'spritesheet.png'), png());
  await writePet(path.join(codex, 'escape'), JSON.stringify({ spritesheetPath: '../x.webp' }));
  await writePet(path.join(codex, 'nested'), JSON.stringify({ spritesheetPath: 'a/b.webp' }));
  await copyFile(folio, path.join(codex, 'x.webp'));
  await mkdir(path.join(codex, 'nested', 'a'));
  await copyFile(folio, path.join(codex, 'nested', 'a', 'b.webp'));
  await writePet(path.join(codex, 'large'), JSON.stringify({ name: 'x'.repeat(65536) }), 'spritesheet.webp');
  await writePet(path.join(codex, 'invalid-json'), '[]', 'spritesheet.webp');
  if (process.platform !== 'win32') {
    await writePet(path.join(codex, 'link'), '{}');
    await symlink(folio, path.join(codex, 'link', 'spritesheet.webp'));
    await mkdir(path.join(root, 'outside'));
    await symlink(path.join(root, 'outside'), path.join(codex, 'linked-folder'));
    await writePet(path.join(codex, 'linked-manifest'), '{}', 'spritesheet.webp');
    await rm(path.join(codex, 'linked-manifest', 'pet.json'));
    await symlink(path.join(builtin, 'pet.json'), path.join(codex, 'linked-manifest', 'pet.json'));
  }
  const pets = await library.list();
  assert.deepEqual(pets.map(p => [p.key, p.displayName, p.version]), [
    ['builtin:folio', '小书', 1], ['codex:legacy', 'Legacy', 2], ['codex:test pet', 'Test pet', 1],
  ]);
  assert.equal(pets[1].id, 'legacy');
  assert.equal(pets[1].description.length, 200);
  assert.equal(pets[2].url, 'lectern-pet://codex/test%20pet/spritesheet');
  const response = await library.response(pets[2].url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Content-Type'), 'image/webp');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  for (const request of ['lectern-pet://codex/legacy/pet.json', pets[2].url + '?extra', 'lectern-pet://codex/%2e%2e/spritesheet']) {
    assert.equal((await library.response(request)).status, 404);
  }
  await rm(path.join(codex, 'test pet'), { recursive: true });
  await library.refresh(pets[2].key);
  assert.equal(library.get(pets[2].key), undefined);
  assert.equal((await library.response(pets[2].url)).status, 404);
});

test('imports folders without rewriting their manifest, resolves collisions and exports Codex fields', async t => {
  const { root, userData, library } = await fixture(t);
  const source = path.join(root, 'folder'), target = path.join(root, 'export');
  await writePet(source, manifestText, manifest.spritesheetPath);
  await mkdir(target);
  const results = await Promise.all([library.import(source), library.import(source)]);
  assert.deepEqual(results.map(item => item.key), ['imported:test-pet', 'imported:test-pet-2']);
  assert.equal(await readFile(path.join(userData, 'pets', 'test-pet', 'pet.json'), 'utf8'), manifestText);
  await writeFile(path.join(source, 'pet.json'), JSON.stringify({ ...manifest, miscellaneous: true, name: 'Legacy' }));
  const third = await library.import(source);
  const exported = await library.export(third.key, target);
  assert.equal(exported, path.join(target, manifest.id));
  assert.equal(await readFile(path.join(exported, 'pet.json'), 'utf8'), JSON.stringify(manifest, null, 2) + '\n');
  await assert.rejects(library.export(third.key, target), /目标文件夹里已有 Test_Pet/);
  await library.list();
  await assert.rejects(library.remove('builtin:folio'), /无法删除宠物/);
  await library.remove(third.key);
  assert.equal(library.get(third.key), undefined);
});

test('imports root and one-folder zip manifests and rejects unsafe or oversized zip entries', async t => {
  const { root, library } = await fixture(t);
  const bytes = Buffer.from(JSON.stringify({ displayName: 'Zipped pet' }));
  const files: [string, Buffer][] = [['pet.json', bytes], ['spritesheet.png', png()]];
  const top = path.join(root, 'Zipped Pet.zip'), nested = path.join(root, 'nested.zip');
  await writeZip(top, files);
  await writeZip(nested, files.map(([name, bytes]) => [`folder/${name}`, bytes]));
  assert.equal((await library.import(top)).key, 'imported:zipped-pet');
  assert.equal((await library.import(nested)).key, 'imported:nested');
  for (const name of ['../evil', '/abcdef', 'C:/evil', 'ab\\evil']) {
    const zip = path.join(root, 'unsafe.zip');
    await writeZip(zip, [...files, ['badname', Buffer.from('unused')]], ['badname', name]);
    await assert.rejects(library.import(zip), /zip 内容不安全/);
  }
  const ambiguous = path.join(root, 'ambiguous.zip');
  await writeZip(ambiguous, [...files.map(([name, bytes]): [string, Buffer] => [`folder/${name}`, bytes]), ['elsewhere/readme', bytes]]);
  await assert.rejects(library.import(ambiguous), /zip 内容不安全/);
  const large = path.join(root, 'large.zip');
  await writeZip(large, [['pet.json', bytes], ['spritesheet.png', Buffer.alloc(20 * 1024 * 1024 + 1)]]);
  await assert.rejects(library.import(large), /文件太大/);
});
