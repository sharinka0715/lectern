import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { ZipFile } from 'yazl';
import { WorkspaceArtifacts } from '../src/backend/artifacts';
import { runCommand, Transport, type CommandOptions } from '../src/backend/transport';
import { ArtifactAccess } from '../src/main/artifact-access';
import { HTML_PREVIEW_SCHEME, HtmlPreviewRegistry } from '../src/main/html-preview';
import { allowMediaPreviewRequest, MEDIA_PREVIEW_SCHEME, MediaPreviewRegistry } from '../src/main/media-preview';
import type { Workspace } from '../src/shared/types';

const posix = { skip: process.platform === 'win32' ? 'Shell host fixtures run on POSIX' : false };

function paddedPng(padBytes: number): Buffer {
  const base = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  // Insert a spec-compliant tEXt chunk before the trailing 12-byte IEND chunk.
  const iendStart = base.length - 12;
  const payload = Buffer.concat([Buffer.from('Comment\0'), Buffer.alloc(padBytes, 0x41)]);
  const type = Buffer.from('tEXt');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(payload.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, payload])), 0);
  return Buffer.concat([base.subarray(0, iendStart), len, type, payload, crc, base.subarray(iendStart)]);
}

async function zipBytes(entries: Record<string, string | Buffer>): Promise<Buffer> {
  const z = new ZipFile();
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((res, rej) => {
    z.outputStream.on('data', c => chunks.push(c)).once('error', rej).once('end', () => res(Buffer.concat(chunks)));
  });
  for (const [name, content] of Object.entries(entries)) {
    z.addBuffer(typeof content === 'string' ? Buffer.from(content) : content, name, { compress: false });
  }
  z.end();
  return done;
}

async function setup(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'lectern-media-test-')));
  const cwd = join(root, 'proj');
  await mkdir(cwd, { recursive: true });
  const workspace: Workspace = { id: 'ws-local', name: 'proj', kind: 'local', cwd };
  const artifacts = new WorkspaceArtifacts(new Transport());
  const htmlPreviews = new HtmlPreviewRegistry();
  const mediaPreviews = new MediaPreviewRegistry({ maxEntries: 8, maxTempFiles: 2, maxTempBytes: 50 * 1024 * 1024 });
  t.after(async () => {
    await mediaPreviews.clear();
    htmlPreviews.clear();
    await rm(root, { recursive: true, force: true });
  });
  return { root, cwd, workspace, artifacts, htmlPreviews, mediaPreviews };
}

test('MediaPreviewRegistry streams local files with HTTP Range 206, HEAD, 416, and workspace isolation', async t => {
  const { root, mediaPreviews } = await setup(t);
  const filePath = join(root, 'sample.bin');
  const payload = Buffer.from('0123456789abcdefghijklmnopqrstuvwxyz');
  await writeFile(filePath, payload);
  let valid = true;
  const url = mediaPreviews.registerLocal({
    workspaceId: 'w1',
    workspaceIdentity: 'id-1',
    filePath,
    fileName: 'sample.bin',
    size: payload.length,
    mime: 'application/octet-stream',
  });
  assert.match(url, /^lectern-media:\/\/[a-f0-9]{32}\/sample\.bin$/);

  const full = await mediaPreviews.handleRequest(new Request(url), () => valid);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  assert.equal(full.headers.get('content-length'), String(payload.length));
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), payload);

  const head = await mediaPreviews.handleRequest(new Request(url, { method: 'HEAD' }), () => valid);
  assert.equal(head.status, 200);
  assert.equal((await head.arrayBuffer()).byteLength, 0);

  const partial = await mediaPreviews.handleRequest(new Request(url, { headers: { Range: 'bytes=10-19' } }), () => valid);
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), `bytes 10-19/${payload.length}`);
  assert.equal(await partial.text(), 'abcdefghij');

  const suffix = await mediaPreviews.handleRequest(new Request(url, { headers: { Range: 'bytes=-5' } }), () => valid);
  assert.equal(suffix.status, 206);
  assert.equal(await suffix.text(), 'vwxyz');

  const badRange = await mediaPreviews.handleRequest(new Request(url, { headers: { Range: 'bytes=999-1000' } }), () => valid);
  assert.equal(badRange.status, 416);

  const methodNotAllowed = await mediaPreviews.handleRequest(new Request(url, { method: 'POST' }), () => valid);
  assert.equal(methodNotAllowed.status, 405);

  valid = false;
  const revoked = await mediaPreviews.handleRequest(new Request(url), () => valid);
  assert.equal(revoked.status, 404);
});

test('MediaPreviewRegistry evicts oldest temp files and cleans all temp files on clear()', async t => {
  const { root, mediaPreviews } = await setup(t);
  const f1 = join(root, 't1.png'), f2 = join(root, 't2.png'), f3 = join(root, 't3.png');
  await Promise.all([writeFile(f1, 'one'), writeFile(f2, 'two'), writeFile(f3, 'three')]);
  const reg = (filePath: string, name: string) => mediaPreviews.registerTemp({
    workspaceId: 'w', workspaceIdentity: 'id', filePath, fileName: name, size: 3, mime: 'image/png',
  });
  const u1 = reg(f1, 't1.png');
  reg(f2, 't2.png');
  reg(f3, 't3.png'); // exceeds maxTempFiles=2 -> evicts t1.png
  assert.equal((await mediaPreviews.handleRequest(new Request(u1))).status, 404);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(existsSync(f1), false, 'evicted temp file should be deleted from disk');
  assert.equal(existsSync(f2), true);
  assert.equal(existsSync(f3), true);
  await mediaPreviews.clear();
  assert.equal(existsSync(f2), false, 'clear() must delete remaining temp files');
  assert.equal(existsSync(f3), false);
});

test('allowMediaPreviewRequest isolates lectern-media:// from untrusted frames and non-main windows', () => {
  const mediaUrl = `${MEDIA_PREVIEW_SCHEME}://${'a'.repeat(32)}/photo.png`;
  const htmlFrame = { url: `${HTML_PREVIEW_SCHEME}://${'b'.repeat(32)}/index.html`, parent: { url: 'file:///app/index.html', parent: null } };
  assert.equal(allowMediaPreviewRequest({ url: mediaUrl, resourceType: 'image', isMainWindow: true }), true);
  assert.equal(allowMediaPreviewRequest({ url: mediaUrl, resourceType: 'media', isMainWindow: true }), true);
  assert.equal(allowMediaPreviewRequest({ url: mediaUrl, resourceType: 'subFrame', isMainWindow: true }), true);
  assert.equal(allowMediaPreviewRequest({ url: mediaUrl, resourceType: 'mainFrame', isMainWindow: true }), false);
  assert.equal(allowMediaPreviewRequest({ url: mediaUrl, resourceType: 'image', isMainWindow: false }), false);
  assert.equal(allowMediaPreviewRequest({ url: `${MEDIA_PREVIEW_SCHEME}://bad/photo.png`, resourceType: 'image', isMainWindow: true }), false);
  assert.equal(allowMediaPreviewRequest({ url: mediaUrl, resourceType: 'image', isMainWindow: true, frame: htmlFrame }), false,
    'sandboxed HTML preview iframes must never access lectern-media://');
});

test('oversized media, PDF, Office, and HTML offer Open anyway and stream cleanly without RAM bloat', posix, async t => {
  const { cwd, workspace, artifacts, htmlPreviews, mediaPreviews } = await setup(t);
  const access = new ArtifactAccess(() => workspace, artifacts, {
    allowOutside: async () => false, saveAs: async () => undefined,
  }, htmlPreviews, undefined, mediaPreviews);

  // 1. > 12 MiB valid PNG: initial preview sniffs 64 KiB and asks; whole=true returns lectern-media:// with no data copy.
  const pngBytes = paddedPng(12 * 1024 * 1024 + 512);
  await writeFile(join(cwd, 'huge.png'), pngBytes);
  const askPng = await access.preview(workspace.id, 'huge.png', false);
  assert.equal(askPng.kind, 'image');
  assert.equal(askPng.large, true);
  assert.equal(askPng.data, undefined);
  assert.equal(askPng.previewUrl, undefined);

  const openPng = await access.preview(workspace.id, 'huge.png', true);
  assert.equal(openPng.kind, 'image');
  assert.equal(openPng.large, undefined);
  assert.equal(openPng.data, undefined, 'streamed large media must not serialize a giant Uint8Array over IPC');
  assert.match(openPng.previewUrl ?? '', /^lectern-media:\/\//);
  const pngRange = await mediaPreviews.handleRequest(
    new Request(openPng.previewUrl!, { headers: { Range: 'bytes=0-7' } }),
    entry => access.verifyMediaPreview(entry),
  );
  assert.equal(pngRange.status, 206);
  assert.deepEqual(Buffer.from(await pngRange.arrayBuffer()), pngBytes.subarray(0, 8));

  // 2. > 12 MiB fake PNG (random binary) stays binary and never offers Open anyway.
  await writeFile(join(cwd, 'fake.png'), Buffer.alloc(12 * 1024 * 1024 + 100, 0x99));
  const fakePng = await access.preview(workspace.id, 'fake.png', false);
  assert.equal(fakePng.kind, 'binary');
  assert.equal(fakePng.large, undefined);

  // 3. > 24 MiB Office .xlsx (padded with an unreferenced media blob) asks first, then extracts from disk via yauzl.openPromise.
  const hugeXlsx = await zipBytes({
    'xl/workbook.xml': '<workbook><sheets><sheet name="BigData" r:id="r1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="r1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Hello</t></is></c><c r="B1"><v>42</v></c></row></sheetData></worksheet>',
    'xl/media/padding.bin': Buffer.alloc(24 * 1024 * 1024 + 1024, 0x55),
  });
  await writeFile(join(cwd, 'heavy.xlsx'), hugeXlsx);
  const askXlsx = await access.preview(workspace.id, 'heavy.xlsx', false);
  assert.equal(askXlsx.kind, 'document');
  assert.equal(askXlsx.large, true);
  assert.equal(askXlsx.office, undefined);

  const openXlsx = await access.preview(workspace.id, 'heavy.xlsx', true);
  assert.equal(openXlsx.kind, 'document');
  assert.equal(openXlsx.large, undefined);
  assert.equal(openXlsx.office?.kind, 'xlsx');
  assert.equal(openXlsx.office?.sheets[0].name, 'BigData');
  assert.equal(openXlsx.office?.sheets[0].rows[0].cells[0].value, 'Hello');

  // 4. > 16 MiB HTML asks first, then whole=true streams the complete HTML via lectern-preview:// while source caps at 16 MiB.
  const htmlHead = '<!doctype html><html><body><h1>Big Report</h1><!--';
  const htmlTail = '--></body></html>';
  const bigHtml = htmlHead + 'x'.repeat(16 * 1024 * 1024 + 2048) + htmlTail;
  await writeFile(join(cwd, 'report.html'), bigHtml);
  const askHtml = await access.preview(workspace.id, 'report.html', false);
  assert.equal(askHtml.kind, 'html');
  assert.equal(askHtml.large, true);
  assert.equal(askHtml.previewUrl, undefined);

  const openHtml = await access.preview(workspace.id, 'report.html', true);
  assert.equal(openHtml.kind, 'html');
  assert.equal(openHtml.truncated, true);
  assert.match(openHtml.previewUrl ?? '', /^lectern-preview:\/\//);
  const htmlTailRes = await htmlPreviews.handleRequest(
    new Request(openHtml.previewUrl!, { headers: { Range: `bytes=${Buffer.byteLength(bigHtml) - htmlTail.length}-${Buffer.byteLength(bigHtml) - 1}` } }),
    (session, abs, isEntry) => access.readHtmlPreviewResource(session, abs, isEntry),
  );
  assert.equal(htmlTailRes.status, 206);
  assert.equal(await htmlTailRes.text(), htmlTail, 'streamed large HTML entry delivers bytes past 16 MiB');
});

test('simulated SSH oversized media streams to a temp file and cleans up on access.reset()', posix, async t => {
  const { cwd, workspace, htmlPreviews, mediaPreviews } = await setup(t);
  const pngBytes = paddedPng(12 * 1024 * 1024 + 256);
  await writeFile(join(cwd, 'remote.png'), pngBytes);
  const sshWorkspace: Workspace = { id: 'ws-ssh', name: 'remote', kind: 'ssh', host: 'fake-host', cwd };
  const fakeTransport = new class extends Transport {
    override run(_ws: Workspace, script: string, options?: CommandOptions) {
      return runCommand(workspace, script, options);
    }
  }();
  const artifacts = new WorkspaceArtifacts(fakeTransport);
  const access = new ArtifactAccess(() => sshWorkspace, artifacts, {
    allowOutside: async () => false, saveAs: async () => undefined,
  }, htmlPreviews, undefined, mediaPreviews);

  const opened = await access.preview(sshWorkspace.id, 'remote.png', true);
  assert.equal(opened.kind, 'image');
  assert.equal(opened.data, undefined);
  assert.match(opened.previewUrl ?? '', /^lectern-media:\/\//);
  let capturedTempPath = '';
  const res = await mediaPreviews.handleRequest(
    new Request(opened.previewUrl!, { headers: { Range: 'bytes=0-15' } }),
    entry => { capturedTempPath = entry.filePath; return access.verifyMediaPreview(entry); },
  );
  assert.equal(res.status, 206);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), pngBytes.subarray(0, 16));
  assert.ok(capturedTempPath && existsSync(capturedTempPath));
  await access.reset();
  assert.equal(existsSync(capturedTempPath), false, 'SSH temp preview file must be deleted on reset()');
});
