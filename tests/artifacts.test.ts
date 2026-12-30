import { fixtureClaudeConfig } from './helpers/claude-config';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, truncate, writeFile, rename } from 'node:fs/promises';
import { crc32, deflateSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { Backend } from '../src/backend';
import { THUMB_BYTES, THUMB_EDGE, THUMB_INPUT_BYTES, thumbnailPreview } from '../src/backend/image-thumbnail';
import { transcriptAttachments } from '../src/core/transcript-attachments';
import { AttachmentThumbnails, attachmentPreview } from '../src/main/message-attachment';
import { WorkspaceArtifacts } from '../src/backend/artifacts';
import { Transport, runCommand, quoteShell, type CommandOptions } from '../src/backend/transport';
import { ArtifactAccess } from '../src/main/artifact-access';
import type { Workspace } from '../src/shared/types';

const posix = { skip: process.platform === 'win32' ? 'Shell host fixtures run on POSIX' : false };
async function fixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'lectern-files-')));
  const cwd = join(base, 'Project with spaces'), config = join(cwd, 'custom config');
  await mkdir(config, { recursive: true });
  const workspace: Workspace = { id: 'artifact', name: '目录', kind: 'local', cwd };
  fixtureClaudeConfig(config);
  const backend = new Backend();
  t.after(async () => { await backend.dispose(); await rm(base, { recursive: true, force: true }); });
  return { base, cwd, config, workspace, artifacts: backend.artifacts };
}

test('project paths, bytes, directories and unsupported files use the same scoped reader', posix, async t => {
  const { cwd, config, workspace, artifacts } = await fixture(t);
  const folder = "报告 ' $资料", path = folder + '/说明.md';
  await mkdir(join(cwd, folder));
  await writeFile(join(cwd, path), '# 中文\n');
  await writeFile(join(cwd, 'demo.ts'), 'export const ok = true;\n');
  await writeFile(join(cwd, 'empty.txt'), '');
  await writeFile(join(cwd, 'unknown.bin'), Buffer.from([0, 0xff, 10, 0, 0x81]));
  await writeFile(join(cwd, 'fake.png'), '<script>active-markup</script>');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+paWQAAAAASUVORK5CYII=', 'base64');
  await writeFile(join(cwd, 'tiny-image'), png);
  await writeFile(join(cwd, 'file.pdf'), '%PDF-1.4\nsample');
  await mkdir(join(cwd, '.ssh')); await writeFile(join(cwd, '.env'), 'secret');
  await writeFile(join(config, 'hidden.txt'), 'secret'); await symlink('demo.ts', join(cwd, 'link'));
  await symlink(folder, join(cwd, 'dirlink'));
  const listing = await artifacts.list(workspace);
  // A folder lists everything in it, links and dotfiles included.
  assert.deepEqual(new Set(listing.entries.map(entry => entry.name)), new Set([folder, 'demo.ts', 'empty.txt', 'unknown.bin', 'tiny-image', 'file.pdf', 'fake.png',
    '.ssh', '.env', 'custom config', 'link', 'dirlink']));
  assert.equal((await artifacts.preview(workspace, './' + folder)).kind, 'directory');
  const markdown = await artifacts.preview(workspace, join(cwd, path));
  assert.deepEqual([markdown.path, markdown.kind, markdown.text], [path, 'markdown', '# 中文\n']);
  assert.equal((await artifacts.preview(workspace, 'demo.ts')).kind, 'code');
  assert.equal((await artifacts.preview(workspace, 'empty.txt')).text, '');
  for (const opaque of ['unknown.bin', 'fake.png']) assert.equal((await artifacts.preview(workspace, opaque)).kind, 'binary');
  const image = await artifacts.preview(workspace, 'tiny-image');
  assert.equal(image.mime, 'image/png'); assert.deepEqual(Buffer.from(image.data!), png);
  assert.equal((await artifacts.preview(workspace, 'file.pdf')).kind, 'pdf');
  // Any path opens when asked for: credentials, Claude configuration and links too.
  for (const [path, text] of [['.env', 'secret'], ['custom config/hidden.txt', 'secret'], ['link', 'export const ok = true;\n'], ['dirlink/说明.md', '# 中文\n']]) {
    assert.equal((await artifacts.preview(workspace, path)).text, text, path);
    assert.equal((await artifacts.prepareDownload(workspace, path)).name, path.split('/').at(-1));
  }
  assert.equal((await artifacts.preview(workspace, 'dirlink')).kind, 'directory');
  for (const bad of ['.ssh/xyz', 'file:///etc/passwd', 'https://host/test', 'test\0x']) {
    await assert.rejects(() => artifacts.preview(workspace, bad));
    await assert.rejects(() => artifacts.prepareDownload(workspace, bad));
  }
  await assert.rejects(() => artifacts.list(workspace, 'demo.ts'), /文件夹/);
  await assert.rejects(() => artifacts.prepareDownload(workspace, folder), /文件/);
});

test('workspace reference lookup returns only unique readable targets and checks explicit outside paths without searching there', posix, async t => {
  const { base, cwd, config, workspace, artifacts } = await fixture(t);
  const sibling = join(base, 'another project');
  for (const folder of ['src/panel', 'app', '.ssh', sibling]) await mkdir(folder === sibling ? folder : join(cwd, folder), { recursive: true });
  await Promise.all(['src/panel/ProxyPanel.tsx', 'index.ts', 'app/index.ts', '.ssh/ProxyPanel.tsx', '.ssh/only.ts',
    'custom config/private.ts', 'app/id_rsa.pem', 'src/panel/a[*].txt', 'app/sp ace.md'].map(file => writeFile(join(cwd, file), file)));
  await writeFile(join(sibling, 'index.ts'), 'other workspace');
  await symlink(sibling, join(cwd, 'link-out'));
  await symlink('src/panel/ProxyPanel.tsx', join(cwd, 'linked.ts'));
  const calls: string[] = [];
  const access = new ArtifactAccess(id => id === workspace.id ? workspace : { ...workspace, id, cwd: sibling }, artifacts, {
    allowOutside: async (_, path) => { calls.push(path); return false; }, saveAs: async () => undefined,
  });
  const refs = ['ProxyPanel.tsx', 'index.ts', './index.ts', 'missing.ts', 'only.ts', 'private.ts', 'id_rsa.pem', 'linked.ts',
    'link-out/index.ts', '../another project/index.ts', '../absent/also-absent.ts', '.ssh/only.ts', join(config, 'private.ts'),
    'a[*].txt', 'app/sp ace.md', join(cwd, 'app/index.ts'), 'app'];
  assert.deepEqual(await access.resolve(workspace.id, refs), [
    { path: 'src/panel/ProxyPanel.tsx' }, null, { path: 'index.ts' }, 'missing', 'missing', 'missing', null, 'missing',
    { path: 'link-out/index.ts' }, { path: join(sibling, 'index.ts') }, null, { path: '.ssh/only.ts' }, { path: 'custom config/private.ts' }, { path: 'src/panel/a[*].txt' }, { path: 'app/sp ace.md' }, { path: 'app/index.ts' }, { path: 'app' },
  ]);
  assert.deepEqual(calls, []);
  // A bare name that searches skip (.env, keys) is checked at the root only, never looked for elsewhere.
  await writeFile(join(cwd, '.env'), 'x');
  assert.deepEqual(await access.resolve(workspace.id, ['.env', 'id_rsa.pem']), [{ path: '.env' }, null]);
  // Written from a subfolder: a relative path that is not at the root is found below it when unique.
  await mkdir(join(cwd, 'tools/video/build'), { recursive: true });
  await writeFile(join(cwd, 'tools/video/build/clip_v10.mp4'), 'mp4'); await writeFile(join(cwd, 'tools/video/build/clip_v10.srt'), 'srt');
  assert.deepEqual(await access.resolve(workspace.id, ['build/clip_v10.mp4', 'clip_v10.srt', 'panel/ProxyPanel.tsx', 'video/missing.mp4']), [
    { path: 'tools/video/build/clip_v10.mp4' }, { path: 'tools/video/build/clip_v10.srt' }, { path: 'src/panel/ProxyPanel.tsx' }, null,
  ], 'a build folder the batch names is searched for its bare names too');
  assert.deepEqual(await access.resolve(workspace.id, ['clip_v10.srt']), ['missing'], 'build output stays out of a plain name search');
  await mkdir(join(cwd, 'tools/other/build'), { recursive: true }); await writeFile(join(cwd, 'tools/other/build/clip_v10.mp4'), 'other');
  assert.deepEqual(await access.resolve(workspace.id, ['build/clip_v10.mp4', 'video/build/clip_v10.mp4']), [null, { path: 'tools/video/build/clip_v10.mp4' }],
    'two candidates are ambiguous; a longer path settles it');
  await rm(join(cwd, 'index.ts'));
  for (const generated of ['node_modules/pkg', 'dist', '.venv', 'target/debug']) {
    await mkdir(join(cwd, generated), { recursive: true }); await writeFile(join(cwd, generated, 'index.ts'), 'not project source');
  }
  assert.deepEqual(await access.resolve(workspace.id, ['index.ts', 'node_modules/pkg/index.ts']), [
    { path: 'app/index.ts' }, { path: 'node_modules/pkg/index.ts' },
  ]);
  assert.deepEqual(await access.resolve('second', ['ProxyPanel.tsx', 'index.ts']), ['missing', { path: 'index.ts' }]);
  await assert.rejects(() => access.resolve(workspace.id, Array(33).fill('x')), /批次/);
});

test("a reply's relative paths are resolved from the directory Claude Code was in when it wrote them", posix, async t => {
  const { base, cwd, config, workspace, artifacts } = await fixture(t);
  const sub = join(cwd, 'sub'), outside = join(base, 'added dir');
  for (const folder of [join(sub, 'deep'), join(cwd, 'other'), outside]) await mkdir(folder, { recursive: true });
  await Promise.all([join(cwd, 'notes.md'), join(sub, 'notes.md'), join(sub, 'deep/x.md'), join(cwd, 'other/unique.md'), join(cwd, 'root-only.md'),
    join(outside, 'data.csv'), join(sub, '.env')].map(file => writeFile(file, file)));
  const access = new ArtifactAccess(() => workspace, artifacts, { allowOutside: async () => false, saveAs: async () => undefined });
  const at = (dir: string, ...paths: string[]) => paths.map(path => ({ path, cwd: dir }));
  // Without a directory (or written at the root) a name in two places is as before; at the root, the root's file is the one meant.
  assert.deepEqual(await access.resolve(workspace.id, ['notes.md', ...at(cwd, 'notes.md', 'sub/notes.md', 'unique.md', '../added dir/data.csv')]), [
    null, { path: 'notes.md' }, { path: 'sub/notes.md' }, { path: 'other/unique.md' }, { path: join(outside, 'data.csv') },
  ]);
  // In a subfolder: exact there first; not there, the folder's rules; never above it for `../`.
  assert.deepEqual(await access.resolve(workspace.id, at(sub, 'notes.md', './notes.md', '../notes.md', 'deep/x.md', 'x.md', 'unique.md', 'root-only.md',
    '../unique.md', '../absent.md', 'absent.md', '.env', '../../added dir/data.csv')), [
    { path: 'sub/notes.md' }, { path: 'sub/notes.md' }, { path: 'notes.md' }, { path: 'sub/deep/x.md' }, { path: 'sub/deep/x.md' },
    { path: 'other/unique.md' }, { path: 'root-only.md' }, null, null, 'missing', { path: 'sub/.env' }, { path: join(outside, 'data.csv') },
  ]);
  // Outside the folder (an --add-dir directory): only that path is checked there, nothing is searched.
  assert.deepEqual(await access.resolve(workspace.id, at(outside, 'data.csv', './data.csv', 'notes.md', 'unique.md', 'sub/notes.md')), [
    { path: join(outside, 'data.csv') }, { path: join(outside, 'data.csv') }, null, null, null,
  ]);
  assert.deepEqual(await access.resolve(workspace.id, [...at(outside, 'unique.md'), 'unique.md']), [null, { path: 'other/unique.md' }]);
  // Claude's configuration resolves like any directory; a directory that is not absolute is ignored.
  await writeFile(join(config, 'private.ts'), 'x');
  assert.deepEqual(await access.resolve(workspace.id, [...at(config, 'private.ts'), ...at('sub', 'notes.md'), ...at(base, 'Project with spaces/notes.md')]),
    [{ path: 'custom config/private.ts' }, null, { path: 'notes.md' }]);
  await assert.rejects(() => access.resolve(workspace.id, [{ path: 'x', cwd: 1 } as never]), /批次/);
});

test('reference searches use the selected transport and discard a changed workspace while in flight', posix, async t => {
  const { base, workspace } = await fixture(t);
  const ssh: Workspace = { id: 'ssh', name: 'same folder', kind: 'ssh', host: 'fixture-host', cwd: '~/project' };
  const other: Workspace = { id: 'other', name: 'same folder', kind: 'ssh', host: 'other-host', cwd: '~/project' };
  // An isolated target home per machine, with the same logical cwd and basename. No actual sshd required.
  for (const ws of [ssh, other]) {
    const parent = join(base, ws.id, 'project', ws.id + '-source');
    await mkdir(parent, { recursive: true }); await writeFile(join(parent, 'index.ts'), ws.id);
  }
  const calls: string[] = [];
  const host = new class extends Transport {
    override run(ws: Workspace, script: string, options?: CommandOptions) {
      assert.ok(ws === ssh || ws === other);
      calls.push(ws.id + ':' + options?.tag);
      return runCommand(workspace, `export HOME=${quoteShell(join(base, ws.id))}\n${script}`, options);
    }
  }();
  const files = new WorkspaceArtifacts(host);
  let selected = ssh;
  const access = new ArtifactAccess(() => selected, files, { allowOutside: async () => false, saveAs: async () => undefined });
  assert.deepEqual(await access.resolve(ssh.id, ['index.ts']), [{ path: 'ssh-source/index.ts' }]);
  const old = access.resolve(ssh.id, ['index.ts']);
  selected = other;
  await assert.rejects(old, /变化/);
  await assert.rejects(() => access.resolve(other.id, ['index.ts'], JSON.stringify(ssh)), /变化/);
  assert.deepEqual(await access.resolve(other.id, ['index.ts']), [{ path: 'other-source/index.ts' }]);
  assert.equal(calls.filter(call => call === 'ssh:artifact.resolve').length, 2);
  assert.equal(calls.filter(call => call === 'other:artifact.resolve').length, 1);
});

test('an incomplete search leaves only its unresolved candidates undecided', async () => {
  const workspace: Workspace = { id: 'fixture', name: 'Fixture', kind: 'local', cwd: '/fixture/project' };
  const locator = [workspace.cwd, workspace.cwd, '/fixture/home', '', '', '', '', ''].join('\0');
  let probes = 'd0\n';
  const artifacts = new WorkspaceArtifacts(new class extends Transport {
    override async run(_workspace: Workspace, _script: string, options?: CommandOptions) {
      return { stdout: Buffer.from(options?.tag === 'artifact.workspace' ? locator : probes), stderr: '' };
    }
  }());
  const references = ['./found.md', '/fixture/outside.md', 'missing.md', 'nested/item.md'];
  assert.deepEqual(await artifacts.resolveReferences(workspace, references), [{ path: 'found.md' }, null, undefined, undefined]);
  probes += '!\n';
  assert.deepEqual(await artifacts.resolveReferences(workspace, references), [{ path: 'found.md' }, null, 'missing', null]);
});

test('direct and cwd-anchored hits skip recursive search and survive fallback search timeouts', posix, async t => {
  const { cwd, workspace } = await fixture(t);
  await mkdir(join(cwd, 'pear/results'), { recursive: true });
  await mkdir(join(cwd, 'docs'), { recursive: true });
  await mkdir(join(cwd, 'nested/deep'), { recursive: true });
  await Promise.all([
    writeFile(join(cwd, 'pear/results/summary.md'), '# summary\n'),
    writeFile(join(cwd, 'docs/guide.md'), '# guide\n'),
    writeFile(join(cwd, 'nested/deep/only.md'), '# only\n'),
  ]);
  const calls: { script: string; signal?: AbortSignal }[] = [];
  let failSearch = false;
  const host = new class extends Transport {
    override run(ws: Workspace, script: string, options?: CommandOptions) {
      if (options?.tag === 'artifact.resolve') {
        calls.push({ script, signal: options.signal });
        if (failSearch && script.includes('find -P')) {
          return Promise.reject(new Error('Local command timed out; no input is retried automatically'));
        }
      }
      return runCommand(ws, script, options);
    }
  }();
  const artifacts = new WorkspaceArtifacts(host);
  assert.deepEqual(await artifacts.resolveReferences(workspace, [
    'pear/results/summary.md', { path: 'docs/guide.md', cwd }, { path: 'guide.md', cwd: join(cwd, 'docs') },
  ]), [{ path: 'pear/results/summary.md' }, { path: 'docs/guide.md' }, { path: 'docs/guide.md' }]);
  assert.equal(calls.length, 1, 'resolved direct/cwd references should not run a second search phase');
  assert.equal(calls[0].script.includes('find -P'), false, 'direct probe script must not invoke find -P');

  calls.length = 0;
  failSearch = true;
  assert.deepEqual(await artifacts.resolveReferences(workspace, [
    'pear/results/summary.md', { path: 'docs/guide.md', cwd }, '/nonexistent/outside.md', 'only.md', 'deep/only.md',
  ]), [{ path: 'pear/results/summary.md' }, { path: 'docs/guide.md' }, null, undefined, undefined]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].script.includes('find -P'), false);
  assert.equal(calls[1].script.includes('find -P'), true);
  assert.ok(calls[1].signal instanceof AbortSignal, 'fallback find must pass an AbortSignal for process-group / SSH cleanup');
  assert.equal(calls[1].script.includes('pear/results/summary.md'), false, 'already-resolved paths are excluded from find');
  assert.equal(calls[1].script.includes('docs/guide.md'), false);
  assert.equal(calls[1].script.includes('only.md'), true);
  assert.equal(calls[1].script.includes('deep/only.md'), true);

  await assert.rejects(() => artifacts.resolveReferences(workspace, ['only.md']), /timed out/);
});

test('paged directory browsing reaches all children including a file named more, in file-name order across pages', posix, async t => {
  const { cwd, workspace, artifacts } = await fixture(t);
  await mkdir(join(cwd, 'dir'));
  await writeFile(join(cwd, 'dir/more'), '');
  assert.equal((await artifacts.list(workspace, 'dir')).entries[0].name, 'more');
  for (let start = 0; start < 252; start += 32) {
    await Promise.all(Array.from({ length: Math.min(32, 252 - start) }, (_, i) => writeFile(join(cwd, 'dir', 'item-' + (start + i)), '')));
  }
  await mkdir(join(cwd, 'dir/Sub')); await writeFile(join(cwd, 'dir/.dot'), '');
  const first = await artifacts.preview(workspace, 'dir');
  assert.equal(first.kind, 'directory');
  if (first.kind !== 'directory') throw new Error('expected directory');
  assert.equal(first.nextOffset, 250);
  const second = await artifacts.list(workspace, 'dir', first.nextOffset);
  assert.equal(second.nextOffset, undefined);
  // The shell lists in byte order (.dot, Sub, item-0, item-1, item-10, item-100, …); pages are sorted as one listing.
  assert.deepEqual([...first.entries, ...second.entries].map(entry => entry.name), ['Sub', '.dot', ...Array.from({ length: 252 }, (_, i) => 'item-' + i), 'more']);
});

test('text and media previews have separate bounds and full downloads preserve arbitrary bytes', posix, async t => {
  const { cwd, base, workspace, artifacts } = await fixture(t);
  // Up to 1 MiB a text file opens at once.
  await writeFile(join(cwd, 'small.log'), '👍'.repeat(200_000));
  const small = await artifacts.preview(workspace, 'small.log');
  assert.deepEqual([small.kind, small.truncated, small.large, small.text?.length], ['text', false, undefined, 400_000]);
  // Larger, only its head is read to tell text from the rest, and the user is asked.
  const text = Buffer.from('👍'.repeat(300_000));
  await writeFile(join(cwd, 'text.log'), Buffer.concat([Buffer.from('X'), text]));
  const asked = await artifacts.preview(workspace, 'text.log');
  assert.deepEqual([asked.kind, asked.large, asked.text, asked.size], ['text', true, undefined, text.length + 1]);
  const opened = await artifacts.preview(workspace, 'text.log', undefined, true);
  assert.deepEqual([opened.truncated, opened.large, opened.text?.length], [false, undefined, 600_001]);
  // Over 16 MiB, opening shows the first 16 MiB, cut on a character boundary.
  await writeFile(join(cwd, 'huge.log'), Buffer.concat([Buffer.from('X'), Buffer.from('👍'.repeat(4.5 * 1024 * 1024))]));
  const huge = await artifacts.preview(workspace, 'huge.log', undefined, true);
  assert.equal(huge.truncated, true); assert.ok(huge.text!.length < 8.5 * 1024 * 1024); assert.ok(!huge.text!.includes('\ufffd'));
  // A large binary or image is told apart from its head and never offered as text.
  await writeFile(join(cwd, 'blob.dat'), Buffer.alloc(2 * 1024 * 1024));
  assert.deepEqual([(await artifacts.preview(workspace, 'blob.dat')).kind, (await artifacts.preview(workspace, 'blob.dat')).large], ['binary', undefined]);
  const file = Buffer.alloc(13 * 1024 * 1024, 0x80);
  file.write('%PDF-1.4'); file[file.length - 1] = 0xff;
  const filename = join(cwd, 'large.pdf'), saved = join(base, 'saved copy.pdf');
  await writeFile(filename, file);
  const large = await artifacts.preview(workspace, 'large.pdf');
  assert.equal(large.kind, 'pdf'); assert.equal(large.large, true); assert.equal(large.data, undefined); assert.equal(large.truncated, true);
  const download = await artifacts.prepareDownload(workspace, 'large.pdf');
  await download.saveTo(saved);
  assert.deepEqual(await readFile(saved), file);
  await rename(filename, filename + '.before');
  await writeFile(filename, 'changed');
  await assert.rejects(() => download.saveTo(saved), /已变更/);
  assert.deepEqual(await readFile(saved), file);
  assert.equal((await readdir(base)).some(name => name.startsWith('.lectern-download-')), false);
});

test('audio and video are recognised from their headers and read whole under their own bound', posix, async t => {
  const { cwd, workspace, artifacts } = await fixture(t);
  const box = (brand: string) => Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftyp' + brand + '\0\0\0\0isomiso2'), Buffer.alloc(64, 7)]);
  const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt '), Buffer.alloc(32)]);
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84]), Buffer.from('webm'), Buffer.alloc(40)]);
  const mp3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(400)]);
  const cases: [string, Buffer, string, string][] = [
    ['clip.mp4', box('isom'), 'video', 'video/mp4'], ['phone.mov', box('qt  '), 'video', 'video/quicktime'],
    ['screen.webm', webm, 'video', 'video/webm'], ['voice.m4a', box('M4A '), 'audio', 'audio/mp4'],
    ['tone.wav', wav, 'audio', 'audio/wav'], ['song.mp3', mp3, 'audio', 'audio/mpeg'],
    // Content decides: a video under another name still plays.
    ['recording.bin', box('mp42'), 'video', 'video/mp4'],
  ];
  for (const [name, bytes] of cases) await writeFile(join(cwd, name), bytes);
  for (const [name, bytes, kind, mime] of cases) {
    const preview = await artifacts.preview(workspace, name);
    assert.equal(preview.kind, kind, name); assert.equal(preview.mime, mime, name);
    assert.deepEqual(Buffer.from(preview.data!), bytes, name);
  }
  await writeFile(join(cwd, 'notes.mp4'), 'plain words, not a container');
  const fake = await artifacts.preview(workspace, 'notes.mp4');
  assert.equal(fake.kind, 'binary'); assert.equal(fake.data, undefined); assert.equal(fake.text, undefined);
  // Past 64 MiB nothing is sent; the sparse file is never read.
  await writeFile(join(cwd, 'long.mp4'), box('isom'));
  await truncate(join(cwd, 'long.mp4'), 64 * 1024 * 1024 + 1);
  const long = await artifacts.preview(workspace, 'long.mp4');
  assert.equal(long.kind, 'video'); assert.equal(long.large, true); assert.equal(long.truncated, true); assert.match(long.notice!, /64 MiB/);
  // Images keep the 12 MiB bound even under a video name.
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  await writeFile(join(cwd, 'still.mp4'), Buffer.concat([png, Buffer.alloc(13 * 1024 * 1024)]));
  const still = await artifacts.preview(workspace, 'still.mp4');
  assert.equal(still.kind, 'image'); assert.equal(still.large, true); assert.match(still.notice!, /12 MiB/);
});

test('automatic name searches from a home-folder workspace never walk into macOS privacy folders', { skip: process.platform !== 'darwin' && 'macOS only' }, async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'lectern-home-')));
  const previous = process.env.HOME;
  process.env.HOME = home;
  const backend = new Backend();
  t.after(async () => { process.env.HOME = previous; await backend.dispose(); await rm(home, { recursive: true, force: true }); });
  for (const dir of ['Desktop/thesis', 'Documents', 'Downloads', 'src']) await mkdir(join(home, dir), { recursive: true });
  await Promise.all([
    writeFile(join(home, 'Desktop/thesis/draft-notes.md'), 'on the desktop'),
    writeFile(join(home, 'Documents/plan-notes.md'), 'in documents'),
    writeFile(join(home, 'src/code-notes.md'), 'in the project'),
  ]);
  const workspace: Workspace = { id: 'home', name: 'home', kind: 'local', cwd: home };
  fixtureClaudeConfig(join(home, '.claude'));
  const found = await backend.artifacts.resolveReferences(workspace, ['draft-notes.md', 'plan-notes.md', 'code-notes.md', 'Desktop/thesis/draft-notes.md']);
  assert.deepEqual(found, ['missing', 'missing', { path: 'src/code-notes.md' }, { path: 'Desktop/thesis/draft-notes.md' }],
    'bare names are searched outside the privacy folders; an explicit path still resolves');
  const complete = (prefix: string) => backend.artifacts.complete(workspace, prefix, new AbortController().signal).then(items => items.map(item => item.value));
  assert.deepEqual(await complete('notes'), ['src/code-notes.md']);
  assert.deepEqual(await complete('Desk'), ['Desktop'], 'the folder itself is still offered by name');
  assert.deepEqual(await complete('Desktop/thesis/dr'), ['Desktop/thesis/draft-notes.md'], 'typing into it is an explicit choice');
});

test('outside access requires explicit consent, grants only the selected path, expires with the window, and saves only on confirmation', posix, async t => {
  const { base, workspace, artifacts } = await fixture(t);
  const outside = join(base, 'outside'), sibling = join(base, 'sibling.txt');
  await mkdir(outside); await writeFile(join(outside, 'ok.txt'), 'ok'); await writeFile(sibling, 'sibling');
  await assert.rejects(() => artifacts.preview(workspace, '../outside/ok.txt'), /工作目录之外/);
  const prompts: string[] = [], saves: string[] = [];
  let accept = false, destination: string | undefined;
  const access = new ArtifactAccess(() => workspace, artifacts, {
    allowOutside: async (_, path) => { prompts.push(path); return accept; },
    saveAs: async name => { saves.push(name); return destination; },
  });
  await assert.rejects(() => access.previewInlineImage(workspace.id, outside + '/plot.png'), /工作目录之外/);
  assert.equal(prompts.length, 0);
  await assert.rejects(() => access.preview(workspace.id, outside), /取消/);
  accept = true;
  const dir = await access.preview(workspace.id, outside); assert.equal(dir.path, outside); assert.equal(dir.kind, 'directory');
  accept = false;
  assert.equal((await access.preview(workspace.id, outside + '/ok.txt')).text, 'ok');
  await assert.rejects(() => access.preview(workspace.id, sibling), /取消/);
  await mkdir(join(outside, '.ssh')); await writeFile(join(outside, '.ssh/config'), 'Host x');
  assert.equal((await access.preview(workspace.id, join(outside, '.ssh/config'))).text, 'Host x', 'inside the granted folder, credentials open too');
  assert.deepEqual(prompts, [outside, outside, sibling]);
  assert.equal(await access.download(workspace.id, outside + '/ok.txt'), false);
  destination = join(base, 'saved');
  assert.equal(await access.download(workspace.id, outside + '/ok.txt'), true);
  assert.deepEqual(saves, ['ok.txt', 'ok.txt']);
  assert.equal(await readFile(destination, 'utf8'), 'ok');
  access.reset();
  await assert.rejects(() => access.preview(workspace.id, outside + '/ok.txt'), /取消/);
});

test('static SVG renders as an image and SVG with active content or off-file dependencies renders as escaped code', posix, async t => {
  const { cwd, workspace, artifacts } = await fixture(t);
  const safe = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><defs><linearGradient id="tone"><stop offset="1" stop-color="#ffcc00"/></linearGradient></defs><path fill="url(#tone)" d="M0 0 L2 2"/></svg>';
  await writeFile(join(cwd, 'diagram.svg'), safe);
  assert.equal((await artifacts.preview(workspace, 'diagram.svg')).mime, 'image/svg+xml');
  for (const fragment of ['<script/>', '<foreignObject/>', '<a href="https://test.invalid"/>', '<image href="file:///other"/>', '<rect fill="url(https://test.invalid)"/>', '<g onload="alert(1)"/>', '<rect style="fill:red"/>']) {
    const source = safe.replace('</svg>', fragment + '</svg>');
    await writeFile(join(cwd, 'diagram.svg'), source);
    const preview = await artifacts.preview(workspace, 'diagram.svg');
    assert.equal(preview.kind, 'code'); assert.equal(preview.text, source); assert.equal(preview.data, undefined);
  }
});

test('download detects an in-place change of the same length', posix, async t => {
  const { cwd, base, workspace, artifacts } = await fixture(t);
  const file = join(cwd, 'data');
  await writeFile(file, 'before');
  const download = await artifacts.prepareDownload(workspace, 'data');
  await writeFile(file, 'after!');
  await assert.rejects(() => download.saveTo(join(base, 'save.txt')), /已变更/);
});

test('Claude configuration opens like any other folder: CLAUDE.md, settings, skills and sessions', posix, async t => {
  const { cwd, config, workspace, artifacts } = await fixture(t);
  const skill = join(config, 'skills/helper'), command = join(cwd, '.claude/commands/team'), plans = join(config, 'plans');
  for (const dir of [skill, command, plans]) await mkdir(dir, { recursive: true });
  await writeFile(join(skill, 'SKILL.md'), '# Skill');
  await writeFile(join(skill, 'raw.jsonl'), '{"private":true}');
  await writeFile(join(command, 'run.md'), '# Run');
  await writeFile(join(plans, 'current.md'), '# Plan');
  await writeFile(join(plans, 'raw.jsonl'), 'private');
  await writeFile(join(config, 'CLAUDE.md'), '# Rules'); await writeFile(join(config, 'settings.json'), '{}');
  assert.deepEqual((await artifacts.list(workspace, plans)).entries.map(e => e.name), ['current.md', 'raw.jsonl']);
  assert.deepEqual((await artifacts.list(workspace, skill)).entries.map(e => e.name), ['raw.jsonl', 'SKILL.md']);
  for (const path of [join(skill, 'SKILL.md'), join(command, 'run.md'), join(plans, 'current.md'), join(config, 'CLAUDE.md')]) {
    assert.equal((await artifacts.preview(workspace, path)).kind, 'markdown');
  }
  assert.equal((await artifacts.preview(workspace, join(config, 'settings.json'))).text, '{}');
  assert.equal((await artifacts.preview(workspace, join(skill, 'raw.jsonl'))).text, '{"private":true}');
  assert.equal((await artifacts.preview(workspace, config)).kind, 'directory');
  // Still kept out of name searches: a bare CLAUDE.md is not looked for inside the configuration.
  assert.deepEqual(await artifacts.resolveReferences(workspace, ['CLAUDE.md', 'SKILL.md']), ['missing', 'missing']);
});

// High-entropy raster: neither the original dimensions nor the compressed bytes fit a thumbnail.
function samplePng() {
  const width = 960, height = 480;
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]), length = Buffer.alloc(4), crc = Buffer.alloc(4);
    length.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(width); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const pixels = Buffer.alloc((1 + width * 3) * height);
  let seed = 23;
  for (let i = 0; i < pixels.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    if (i % (1 + width * 3)) pixels[i] = seed >>> 24;
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}
function sampleGif() {
  // Two 480×4 frames: red, then blue.
  return Buffer.from('R0lGODdh4AEEAIEAAP8AAAAAAAAAAAAAACwAAAAA4AEEAAAISAABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJs6bNmzhz6tzJs2fHgAAh+QQBAAABACwAAAAA4AEEAIEAAP8AAAAAAAAAAAAISAABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJs6bNmzhz6tzJs2fHgAA7', 'base64');
}
const hostFfmpeg = spawnSync('ffmpeg', ['-version'], { cwd: '/', stdio: 'ignore' }).status === 0;
const hostConverter = process.platform === 'darwin'
  || spawnSync('python3', ['-I', '-c', 'import PIL.Image'], { cwd: '/', stdio: 'ignore' }).status === 0
  || hostFfmpeg;

test('workspace thumbnails send only bounded target-encoded frames over the selected SSH machine', posix, async t => {
  const { cwd, workspace } = await fixture(t);
  const png = samplePng(), gif = sampleGif();
  assert.ok(png.length > THUMB_BYTES);
  await writeFile(join(cwd, 'unusual name'), png); await writeFile(join(cwd, 'anim.gif'), gif);
  const tags: string[] = [];
  const transport = new class extends Transport {
    override async run(ws: Workspace, script: string, options?: CommandOptions) {
      assert.equal(ws.kind, 'ssh');
      tags.push(ws.host + ':' + options?.tag);
      const result = await runCommand(workspace, script, options); // Simulate the target; no real SSH connection.
      if (options?.tag === 'artifact.thumbnail') {
        assert.ok(options.maxBytes! <= THUMB_BYTES + 512);
        assert.ok(result.stdout.length <= options.maxBytes!);
        assert.ok(!result.stdout.includes(png) && !result.stdout.includes(gif));
      }
      return result;
    }
  }();
  const files = new WorkspaceArtifacts(transport);
  for (const host of ['png-host', 'gif-host']) {
    const ws: Workspace = { ...workspace, kind: 'ssh', host }, still = host === 'png-host';
    const name = still ? 'unusual name' : 'anim.gif';
    const preview = await files.thumbnail(ws, name);
    assert.equal(preview.path, name); assert.equal(preview.size, (still ? png : gif).length);
    if (hostConverter) {
      assert.equal(preview.mime, 'image/png'); assert.equal(preview.kind, 'image');
      const bytes = Buffer.from(preview.data!);
      assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [THUMB_EDGE, still ? THUMB_EDGE / 2 : 2]);
    } else { assert.equal(preview.kind, 'binary'); assert.equal(preview.data, undefined); }
  }
  assert.deepEqual(tags, ['png-host:artifact.workspace', 'png-host:artifact.thumbnail', 'gif-host:artifact.workspace', 'gif-host:artifact.thumbnail']);
});

test("a Markdown file's own images load below its directory, inside the folder or opened from outside it", posix, async t => {
  const { base, cwd, workspace, artifacts } = await fixture(t);
  const gif = sampleGif(), docs = join(base, 'docs 文档'), readme = join(docs, 'README.md');
  await mkdir(join(docs, 'pics'), { recursive: true }); await mkdir(join(cwd, 'guide/img'), { recursive: true });
  await writeFile(readme, '# x'); await writeFile(join(docs, 'pics/a.gif'), gif); await writeFile(join(base, 'beside.gif'), gif);
  await writeFile(join(cwd, 'guide/README.md'), '# y'); await writeFile(join(cwd, 'guide/img/b.gif'), gif);
  let prompts = 0;
  const access = new ArtifactAccess(() => workspace, artifacts, { allowOutside: async () => { prompts++; return true; }, saveAs: async () => undefined });
  const image = join(docs, 'pics/a.gif');
  // Not opened yet: its images stay unread, without a prompt.
  await assert.rejects(() => access.previewInlineImageThumbnail(workspace.id, image, readme), /工作目录之外/);
  assert.equal(prompts, 0);
  assert.equal((await access.preview(workspace.id, readme)).kind, 'markdown');
  assert.equal(prompts, 1);
  const thumbnail = await access.previewInlineImageThumbnail(workspace.id, image, readme);
  assert.equal(thumbnail.path, image); assert.equal(thumbnail.kind, hostConverter ? 'image' : 'binary');
  assert.deepEqual(Buffer.from((await access.previewInlineImage(workspace.id, image, readme)).data!), gif);
  // Beside or above the file, or without it: refused as before, never asked.
  for (const path of [join(base, 'beside.gif'), join(docs, 'pics/../../beside.gif')]) {
    await assert.rejects(() => access.previewInlineImageThumbnail(workspace.id, path, readme), /工作目录之外/);
    await assert.rejects(() => access.previewInlineImage(workspace.id, path, readme), /工作目录之外/);
  }
  await assert.rejects(() => access.previewInlineImageThumbnail(workspace.id, image), /工作目录之外/);
  assert.equal(prompts, 1);
  // A file in the folder: its images in the folder as before; out of the folder only below the file's directory.
  assert.equal((await access.previewInlineImageThumbnail(workspace.id, 'guide/img/b.gif', 'guide/README.md')).path, 'guide/img/b.gif');
  await assert.rejects(() => access.previewInlineImageThumbnail(workspace.id, image, 'guide/README.md'), /工作目录之外/);
  assert.equal(prompts, 1);
});

test('automatic thumbnails never use outside grants or original-byte fallbacks', posix, async t => {
  const { base, cwd, workspace, artifacts } = await fixture(t);
  const gif = sampleGif(), outside = join(base, 'outside.gif');
  await writeFile(outside, gif); await symlink(outside, join(cwd, 'link.gif')); await writeFile(join(cwd, 'allowed.gif'), gif);
  await writeFile(join(cwd, 'not.png'), '<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///private"/></svg>');
  await writeFile(join(cwd, 'huge.gif'), gif); await truncate(join(cwd, 'huge.gif'), THUMB_INPUT_BYTES + 1);
  let prompts = 0;
  const access = new ArtifactAccess(() => workspace, artifacts, { allowOutside: async () => { prompts++; return true; }, saveAs: async () => undefined });
  assert.equal((await access.preview(workspace.id, outside)).kind, 'image');
  for (const path of [outside, '.']) await assert.rejects(() => access.previewInlineImageThumbnail(workspace.id, path));
  assert.equal(prompts, 1);
  // A link in the folder is the folder's file, wherever it points.
  assert.equal((await access.previewInlineImageThumbnail(workspace.id, 'link.gif')).path, 'link.gif');
  for (const path of ['not.png', 'huge.gif']) {
    const preview = await access.previewInlineImageThumbnail(workspace.id, path);
    assert.equal(preview.kind, 'binary'); assert.equal(preview.data, undefined);
  }
  const noTools = new WorkspaceArtifacts(new class extends Transport {
    override run(ws: Workspace, script: string, options?: CommandOptions) {
      return runCommand(ws, 'uname() { printf Linux; }; python3() { return 127; }; ffmpeg() { return 127; };\n' + script, options);
    }
  }());
  const placeholder = await noTools.thumbnail(workspace, 'allowed.gif');
  assert.equal(placeholder.kind, 'binary'); assert.equal(placeholder.data, undefined);
  assert.deepEqual(Buffer.from((await artifacts.preview(workspace, 'allowed.gif')).data!), gif);
  if (hostFfmpeg) {
    // When python3 lacks Pillow on a Linux target, ffmpeg still encodes bounded thumbnails and rejects non-raster/huge inputs.
    const ffmpegOnly = new WorkspaceArtifacts(new class extends Transport {
      override run(ws: Workspace, script: string, options?: CommandOptions) {
        return runCommand(ws, 'uname() { printf Linux; }; python3() { return 127; };\n' + script, options);
      }
    }());
    const png = samplePng();
    await writeFile(join(cwd, 'ff.png'), png);
    const ffPng = await ffmpegOnly.thumbnail(workspace, 'ff.png');
    assert.equal(ffPng.kind, 'image'); assert.equal(ffPng.mime, 'image/png');
    const ffBytes = Buffer.from(ffPng.data!);
    assert.deepEqual([ffBytes.readUInt32BE(16), ffBytes.readUInt32BE(20)], [THUMB_EDGE, THUMB_EDGE / 2]);
    const ffGif = await ffmpegOnly.thumbnail(workspace, 'allowed.gif');
    assert.equal(ffGif.kind, 'image');
    const ffGifBytes = Buffer.from(ffGif.data!);
    assert.deepEqual([ffGifBytes.readUInt32BE(16), ffGifBytes.readUInt32BE(20)], [THUMB_EDGE, 2]);
    assert.equal((await ffmpegOnly.thumbnail(workspace, 'not.png')).kind, 'binary');
  }
});

test('embedded thumbnails decode once per revision, share in-flight work, and leave the original intact', posix, async () => {
  const [gif, png] = [sampleGif(), samplePng()].map((bytes, i) => transcriptAttachments('same-record', [
    { type: 'image', title: 'same name', source: { type: 'base64', media_type: i ? 'image/png' : 'image/gif', data: bytes.toString('base64') } },
  ])[0]);
  assert.equal(gif.ref.id, png.ref.id);
  const thumbnails = new AttachmentThumbnails();
  const a = thumbnails.preview(gif);
  assert.equal(thumbnails.preview({ ...gif }), a);
  const b = thumbnails.preview(png);
  assert.notEqual(a, b);
  for (const promise of [a, b]) {
    const preview = await promise;
    if (hostConverter) {
      assert.equal(preview.kind, 'image'); assert.equal(preview.mime, 'image/png');
      const data = Buffer.from(preview.data!);
      assert.ok(data.length <= THUMB_BYTES);
      assert.deepEqual([data.readUInt32BE(16), data.readUInt32BE(20)], [THUMB_EDGE, promise === a ? 2 : THUMB_EDGE / 2]);
    } else { assert.equal(preview.kind, 'binary'); assert.equal(preview.data, undefined); }
  }
  assert.equal(thumbnails.preview(gif), a);
  assert.deepEqual(Buffer.from((await attachmentPreview(gif)).data!), sampleGif());
  assert.deepEqual(Buffer.from((await attachmentPreview(png)).data!), samplePng());
});

test('thumbnail IPC rejects invalid, oversized or non-raster converter output', async () => {
  const png = samplePng();
  assert.equal(thumbnailPreview('x', 'x', png.length, png).kind, 'binary');
  const smallBody = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+paWQAAAAASUVORK5CYII=', 'base64');
  smallBody.writeUInt32BE(90000, 16);
  assert.equal(thumbnailPreview('x', 'x', 0, smallBody).data, undefined);
  const unsupported = transcriptAttachments('row', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from('<svg/>').toString('base64') } }])[0];
  let calls = 0;
  const result = await new AttachmentThumbnails(async () => { calls++; return smallBody; }).preview(unsupported);
  assert.equal(calls, 0); assert.equal(result.kind, 'binary'); assert.equal(result.data, undefined);
});

test('macOS built-in temp-directory alias works for an explicitly approved external file', { skip: process.platform !== 'darwin' && 'macOS only' }, async t => {
  const { workspace, artifacts } = await fixture(t);
  const dir = await mkdtemp('/tmp/lectern-external-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'a.txt');
  await writeFile(path, 'temp');
  const requested: string[] = [];
  const preview = await artifacts.preview(workspace, path, async value => { requested.push(value); });
  assert.equal(preview.text, 'temp'); assert.deepEqual(requested, [await realpath(path)]);
});

test('ArtifactAccess.reveal shows existing local files and folders and rejects missing or SSH targets', posix, async t => {
  const { cwd, workspace, artifacts } = await fixture(t);
  await mkdir(join(cwd, 'sub'), { recursive: true });
  await writeFile(join(cwd, 'sub', 'note.txt'), 'hello');
  const remote: Workspace = { id: 'remote', name: '远端', kind: 'ssh', host: 'box', cwd: '/srv/proj' };
  const revealed: string[] = [];
  const access = new ArtifactAccess(id => id === remote.id ? remote : workspace, artifacts, {
    allowOutside: async () => true,
    saveAs: async () => undefined,
    reveal: value => { revealed.push(value); },
  });
  await access.reveal(workspace.id, 'sub/note.txt');
  await access.reveal(workspace.id, 'sub');
  assert.deepEqual(revealed, [join(cwd, 'sub', 'note.txt'), join(cwd, 'sub')]);
  await assert.rejects(access.reveal(workspace.id, 'sub/missing.txt'), /不存在/);
  await assert.rejects(access.reveal(remote.id, 'sub/note.txt'), /只能在本机文件管理器中显示/);
  assert.equal(revealed.length, 2);
});
