import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { Backend } from '../src/backend';
import { ArtifactAccess } from '../src/main/artifact-access';
import {
  allowHtmlPreviewRequest,
  HTML_PREVIEW_SCHEME,
  HtmlPreviewRegistry,
  mimeForPreviewPath,
  previewFrameNavigation,
  previewTokenFromUrl,
} from '../src/main/html-preview';
import { attachmentPreview } from '../src/main/message-attachment';
import type { Workspace } from '../src/shared/types';

const posix = { skip: process.platform === 'win32' ? 'Shell host fixtures run on POSIX' : false };

async function fixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'lectern-html-preview-')));
  const cwd = join(base, 'workspace with spaces');
  const outside = join(base, 'outside dir');
  await mkdir(cwd, { recursive: true });
  await mkdir(outside, { recursive: true });
  const workspace: Workspace = { id: 'html-ws', name: 'HTML Demo', kind: 'local', cwd };
  const backend = new Backend();
  const registry = new HtmlPreviewRegistry();
  let currentWorkspace = workspace;
  const access = new ArtifactAccess(
    id => {
      if (id !== currentWorkspace.id) throw new Error('missing workspace');
      return currentWorkspace;
    },
    backend.artifacts,
    { allowOutside: async () => true, saveAs: async () => undefined },
    registry,
  );
  const handle = (url: string, init?: RequestInit) => registry.handleRequest(
    new Request(url, init),
    (session, absolutePath, isEntry) => access.readHtmlPreviewResource(session, absolutePath, isEntry),
  );
  t.after(async () => {
    await backend.dispose();
    await rm(base, { recursive: true, force: true });
  });
  return {
    base,
    cwd,
    outside,
    workspace,
    setWorkspace: (next: Workspace) => { currentWorkspace = next; },
    backend,
    registry,
    access,
    handle,
  };
}

test('mimeForPreviewPath maps common web resource types accurately', () => {
  assert.equal(mimeForPreviewPath('index.html'), 'text/html; charset=utf-8');
  assert.equal(mimeForPreviewPath('PAGE.HTM'), 'text/html; charset=utf-8');
  assert.equal(mimeForPreviewPath('assets/app.css'), 'text/css; charset=utf-8');
  assert.equal(mimeForPreviewPath('assets/app.mjs'), 'text/javascript; charset=utf-8');
  assert.equal(mimeForPreviewPath('data/stats.json'), 'application/json; charset=utf-8');
  assert.equal(mimeForPreviewPath('icon.svg'), 'image/svg+xml');
  assert.equal(mimeForPreviewPath('photo.png'), 'image/png');
  assert.equal(mimeForPreviewPath('photo.webp'), 'image/webp');
  assert.equal(mimeForPreviewPath('font.woff2'), 'font/woff2');
  assert.equal(mimeForPreviewPath('module.wasm'), 'application/wasm');
  assert.equal(mimeForPreviewPath('video.mp4'), 'video/mp4');
  assert.equal(mimeForPreviewPath('clip.mp3'), 'audio/mpeg');
  assert.equal(mimeForPreviewPath('doc.pdf'), 'application/pdf');
  assert.equal(mimeForPreviewPath('blob.unknownext'), 'application/octet-stream');
});

test('HtmlPreviewRegistry validates paths, enforces secret/root boundaries, LRU eviction, and Range responses', async () => {
  const registry = new HtmlPreviewRegistry(2);
  const urlA = registry.registerWorkspace({
    workspaceId: 'w1',
    workspaceIdentity: 'id1',
    rootAbsolute: '/repo',
    entryAbsolute: '/repo/reports/中文 报告/index.html',
    hiddenRoots: ['/repo/.claude'],
    privacyRoots: ['/Users/demo/Desktop'],
  });
  const tokenA = previewTokenFromUrl(urlA);
  assert.ok(tokenA);
  assert.equal(urlA, `${HTML_PREVIEW_SCHEME}://${tokenA}/reports/%E4%B8%AD%E6%96%87%20%E6%8A%A5%E5%91%8A/index.html`);

  // Relative, parent, root-relative, query & directory index resolution.
  const entry = registry.resolveRequest(urlA + '?v=1#section');
  assert.equal(entry.ok, true);
  if (entry.ok && entry.kind === 'workspace') {
    assert.equal(entry.isEntry, true);
    assert.equal(entry.absolutePath, '/repo/reports/中文 报告/index.html');
  }
  const sibling = registry.resolveRequest(new URL('./style.css?v=2', urlA).href);
  assert.equal(sibling.ok, true);
  if (sibling.ok && sibling.kind === 'workspace') {
    assert.equal(sibling.isEntry, false);
    assert.equal(sibling.absolutePath, '/repo/reports/中文 报告/style.css');
  }
  const dirIndex = registry.resolveRequest(`${HTML_PREVIEW_SCHEME}://${tokenA}/reports/`);
  assert.equal(dirIndex.ok, true);
  if (dirIndex.ok && dirIndex.kind === 'workspace') {
    assert.equal(dirIndex.absolutePath, '/repo/reports/index.html');
  }

  // Traversal, malformed encodings, secret files, and hidden roots are blocked.
  for (const [badUrl, expected] of [
    [`${HTML_PREVIEW_SCHEME}://${tokenA}/%2e%2e/etc/passwd`, 403],
    [`${HTML_PREVIEW_SCHEME}://${tokenA}/reports/%2e%2e/index.html`, 403],
    [`${HTML_PREVIEW_SCHEME}://${tokenA}/.env`, 403],
    [`${HTML_PREVIEW_SCHEME}://${tokenA}/.env.production`, 403],
    [`${HTML_PREVIEW_SCHEME}://${tokenA}/.git/config`, 403],
    [`${HTML_PREVIEW_SCHEME}://${tokenA}/.ssh/id_rsa`, 403],
    [`${HTML_PREVIEW_SCHEME}://${tokenA}/certs/private.pem`, 403],
    [`${HTML_PREVIEW_SCHEME}://${tokenA}/.claude/settings.json`, 403],
    [`${HTML_PREVIEW_SCHEME}://${tokenA}/%ZZ`, 400],
    [`${HTML_PREVIEW_SCHEME}://${tokenA}/foo%00bar.js`, 400],
    [`${HTML_PREVIEW_SCHEME}://${tokenA}/foo%5cbar.js`, 400],
    [`${HTML_PREVIEW_SCHEME}://not-a-token/index.html`, 400],
    [`${HTML_PREVIEW_SCHEME}://${'f'.repeat(32)}/index.html`, 404],
  ] as const) {
    assert.deepEqual(registry.resolveRequest(badUrl), { ok: false, status: expected }, badUrl);
  }

  // Root '/' external file allows entry itself, blocks sibling paths.
  const rootUrl = registry.registerWorkspace({
    workspaceId: 'w2',
    workspaceIdentity: 'id2',
    rootAbsolute: '/',
    entryAbsolute: '/standalone.html',
    hiddenRoots: [],
    privacyRoots: [],
  });
  assert.equal(registry.resolveRequest(rootUrl).ok, true);
  assert.deepEqual(registry.resolveRequest(new URL('/etc/passwd', rootUrl).href), { ok: false, status: 403 });

  // LRU eviction keeps at most maxSessions (2): touching urlA keeps urlA and evicts rootUrl on 3rd registration.
  assert.equal(registry.resolveRequest(urlA).ok, true);
  const inlineBytes = Buffer.from('<!doctype html><h1>Inline</h1>', 'utf8');
  const inlineUrl = registry.registerInline('demo.html', inlineBytes);
  assert.equal(registry.resolveRequest(rootUrl).ok, false);
  assert.equal(registry.resolveRequest(urlA).ok, true);

  // Inline session serves GET, HEAD, Range (206/416), blocks POST (405) and unknown sibling (404).
  const noopRead = async () => ({ ok: false as const, status: 404 as const });
  const getRes = await registry.handleRequest(new Request(inlineUrl), noopRead);
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(getRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await getRes.text(), '<!doctype html><h1>Inline</h1>');

  const headRes = await registry.handleRequest(new Request(inlineUrl, { method: 'HEAD' }), noopRead);
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('content-length'), String(inlineBytes.length));
  assert.equal(await headRes.text(), '');

  const rangeRes = await registry.handleRequest(new Request(inlineUrl, { headers: { Range: 'bytes=0-8' } }), noopRead);
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get('content-range'), `bytes 0-8/${inlineBytes.length}`);
  assert.equal(await rangeRes.text(), '<!doctype');

  const badRange = await registry.handleRequest(new Request(inlineUrl, { headers: { Range: 'bytes=999-1000' } }), noopRead);
  assert.equal(badRange.status, 416);

  const postRes = await registry.handleRequest(new Request(inlineUrl, { method: 'POST' }), noopRead);
  assert.equal(postRes.status, 405);

  const missingSibling = await registry.handleRequest(new Request(new URL('./other.js', inlineUrl).href), noopRead);
  assert.equal(missingSibling.status, 404);
});

test('allowHtmlPreviewRequest isolates preview CDN access from the main Lectern app window', () => {
  const tokenA = 'a'.repeat(32);
  const tokenB = 'b'.repeat(32);
  const mainFrame = { url: 'file:///app/dist/renderer/index.html', origin: 'file://', parent: null };
  const blankChild = { url: '', origin: 'null', parent: mainFrame };
  const previewFrameA = { url: `${HTML_PREVIEW_SCHEME}://${tokenA}/index.html`, origin: `${HTML_PREVIEW_SCHEME}://${tokenA}`, parent: mainFrame };
  const nestedInA = { url: 'https://embed.example.com/widget', origin: 'https://embed.example.com', parent: previewFrameA };

  // Main renderer mounting the preview iframe is allowed; mainFrame navigation is denied.
  assert.equal(allowHtmlPreviewRequest({
    url: `${HTML_PREVIEW_SCHEME}://${tokenA}/index.html`,
    resourceType: 'subFrame',
    isMainWindow: true,
    frame: blankChild,
    initiatorOrigin: 'file://',
  }), true);
  assert.equal(allowHtmlPreviewRequest({
    url: `${HTML_PREVIEW_SCHEME}://${tokenA}/index.html`,
    resourceType: 'mainFrame',
    isMainWindow: true,
    frame: mainFrame,
  }), false);
  assert.equal(allowHtmlPreviewRequest({
    url: `${HTML_PREVIEW_SCHEME}://${tokenA}/index.html`,
    resourceType: 'subFrame',
    isMainWindow: false,
    frame: blankChild,
  }), false);

  // Main renderer CANNOT fetch external CDN URLs or non-subFrame preview assets.
  assert.equal(allowHtmlPreviewRequest({
    url: 'https://cdn.jsdelivr.net/npm/echarts/dist/echarts.min.js',
    resourceType: 'script',
    isMainWindow: true,
    frame: mainFrame,
    initiatorOrigin: 'file://',
  }), false);
  assert.equal(allowHtmlPreviewRequest({
    url: `${HTML_PREVIEW_SCHEME}://${tokenA}/secret.js`,
    resourceType: 'xhr',
    isMainWindow: true,
    frame: mainFrame,
    initiatorOrigin: 'file://',
  }), false);

  // Inside preview A: same-token assets, external HTTPS/HTTP CDNs, data:/blob:, nested frames, and workers work.
  assert.equal(allowHtmlPreviewRequest({
    url: `${HTML_PREVIEW_SCHEME}://${tokenA}/app.js`,
    resourceType: 'script',
    isMainWindow: true,
    frame: previewFrameA,
    initiatorOrigin: `${HTML_PREVIEW_SCHEME}://${tokenA}`,
  }), true);
  assert.equal(allowHtmlPreviewRequest({
    url: 'https://cdn.jsdelivr.net/npm/echarts/dist/echarts.min.js',
    resourceType: 'script',
    isMainWindow: true,
    frame: previewFrameA,
    initiatorOrigin: `${HTML_PREVIEW_SCHEME}://${tokenA}`,
  }), true);
  assert.equal(allowHtmlPreviewRequest({
    url: 'http://localhost:8080/chart.css',
    resourceType: 'stylesheet',
    isMainWindow: true,
    frame: previewFrameA,
    initiatorOrigin: `${HTML_PREVIEW_SCHEME}://${tokenA}`,
  }), true);
  assert.equal(allowHtmlPreviewRequest({
    url: 'https://fonts.gstatic.com/s/inter/v1/font.woff2',
    resourceType: 'font',
    isMainWindow: true,
    frame: nestedInA,
    initiatorOrigin: 'https://fonts.googleapis.com',
  }), true);
  assert.equal(allowHtmlPreviewRequest({
    url: 'https://cdn.example.com/worker-lib.js',
    resourceType: 'script',
    isMainWindow: true,
    frame: null,
    initiatorOrigin: `${HTML_PREVIEW_SCHEME}://${tokenA}`,
  }), true);
  assert.equal(allowHtmlPreviewRequest({
    url: `blob:${HTML_PREVIEW_SCHEME}://${tokenA}/1234`,
    resourceType: 'script',
    isMainWindow: true,
    frame: previewFrameA,
    initiatorOrigin: `${HTML_PREVIEW_SCHEME}://${tokenA}`,
  }), true);

  // Inside preview A: cross-token preview reads and local/internal schemes are blocked.
  assert.equal(allowHtmlPreviewRequest({
    url: `${HTML_PREVIEW_SCHEME}://${tokenB}/index.html`,
    resourceType: 'xhr',
    isMainWindow: true,
    frame: previewFrameA,
    initiatorOrigin: `${HTML_PREVIEW_SCHEME}://${tokenA}`,
  }), false);
  assert.equal(allowHtmlPreviewRequest({
    url: `${HTML_PREVIEW_SCHEME}://${tokenB}/index.html`,
    resourceType: 'subFrame',
    isMainWindow: true,
    frame: previewFrameA,
    initiatorOrigin: `${HTML_PREVIEW_SCHEME}://${tokenA}`,
  }), false);
  for (const blocked of ['file:///etc/passwd', 'chrome://settings', 'devtools://devtools/bundled/inspector.html', 'lectern-pet://codex/a/spritesheet']) {
    assert.equal(allowHtmlPreviewRequest({
      url: blocked,
      resourceType: 'xhr',
      isMainWindow: true,
      frame: previewFrameA,
      initiatorOrigin: `${HTML_PREVIEW_SCHEME}://${tokenA}`,
    }), false, blocked);
  }

  // Main app renderer retargeting an existing iframe to a fresh token on reload is allowed.
  assert.equal(allowHtmlPreviewRequest({
    url: `${HTML_PREVIEW_SCHEME}://${tokenB}/index.html`,
    resourceType: 'subFrame',
    isMainWindow: true,
    frame: previewFrameA,
    initiatorOrigin: 'http://127.0.0.1:5173',
  }), true);
});

test('previewFrameNavigation keeps same-token links inside the frame, routes http(s) externally, and blocks escapes', () => {
  const tokenA = 'a'.repeat(32);
  const tokenB = 'b'.repeat(32);
  const current = `${HTML_PREVIEW_SCHEME}://${tokenA}/reports/page1.html`;
  assert.equal(previewFrameNavigation(current, `${HTML_PREVIEW_SCHEME}://${tokenA}/reports/page2.html`), 'allow');
  assert.equal(previewFrameNavigation(current, 'https://example.com/docs'), 'external');
  assert.equal(previewFrameNavigation(current, 'http://example.com/'), 'external');
  assert.equal(previewFrameNavigation(current, `${HTML_PREVIEW_SCHEME}://${tokenB}/other.html`), 'block');
  assert.equal(previewFrameNavigation(current, 'file:///etc/passwd'), 'block');
  assert.equal(previewFrameNavigation(current, 'javascript:alert(1)'), 'block');
  assert.equal(previewFrameNavigation(current, 'lectern-pet://codex/a/spritesheet'), 'block');
  // Non-preview frames are untouched.
  assert.equal(previewFrameNavigation('https://embed.example.com/', 'https://embed.example.com/next'), 'allow');
});

test('workspace and external HTML previews serve relative subresources and block symlink escapes end-to-end', posix, async t => {
  const { cwd, outside, workspace, setWorkspace, access, handle } = await fixture(t);
  await mkdir(join(cwd, 'reports'), { recursive: true });
  await mkdir(join(cwd, 'assets'), { recursive: true });
  await writeFile(join(cwd, 'reports/index.html'), '<!doctype html><link rel="stylesheet" href="./style.css"><img src="../assets/dot.png">');
  await writeFile(join(cwd, 'reports/style.css'), 'body { color: navy; }');
  await writeFile(join(cwd, 'assets/shared.css'), 'h1 { font-size: 20px; }');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+paWQAAAAASUVORK5CYII=', 'base64');
  await writeFile(join(cwd, 'assets/dot.png'), png);
  await writeFile(join(cwd, '.env'), 'SECRET=1');
  await writeFile(join(outside, 'secret.txt'), 'top-secret');
  await writeFile(join(outside, 'page.htm'), '<h1>External</h1><script src="./helper.js"></script>');
  await writeFile(join(outside, 'helper.js'), 'window.__loaded = true;');
  await symlink('../assets/shared.css', join(cwd, 'reports/good-link.css'));
  await symlink(join(outside, 'secret.txt'), join(cwd, 'reports/evil-link.txt'));
  await symlink(outside, join(cwd, 'reports/evil-dir'));

  // 1. Workspace HTML preview
  const preview = await access.preview(workspace.id, 'reports/index.html');
  assert.equal(preview.kind, 'html');
  assert.equal(preview.mime, 'text/html');
  assert.ok(preview.text?.includes('style.css'));
  assert.ok(preview.previewUrl?.startsWith(`${HTML_PREVIEW_SCHEME}://`));

  // First entry read uses cached initialEntry; second read reflects live disk changes.
  const first = await handle(preview.previewUrl!);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.match(await first.text(), /style\.css/);

  await writeFile(join(cwd, 'reports/index.html'), '<!doctype html><h1>Updated</h1>');
  const refreshed = await handle(preview.previewUrl!);
  assert.equal(refreshed.status, 200);
  assert.equal(await refreshed.text(), '<!doctype html><h1>Updated</h1>');

  // Relative CSS, parent PNG, and intra-workspace symlink succeed.
  const css = await handle(new URL('./style.css', preview.previewUrl!).href);
  assert.equal(css.status, 200);
  assert.equal(css.headers.get('content-type'), 'text/css; charset=utf-8');
  assert.equal(await css.text(), 'body { color: navy; }');

  const img = await handle(new URL('../assets/dot.png', preview.previewUrl!).href);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await img.arrayBuffer()), png);

  const intraLink = await handle(new URL('./good-link.css', preview.previewUrl!).href);
  assert.equal(intraLink.status, 200);
  assert.equal(await intraLink.text(), 'h1 { font-size: 20px; }');

  // Missing file and directories return 404; secrets and escaping symlinks return 403.
  assert.equal((await handle(new URL('./missing.js', preview.previewUrl!).href)).status, 404);
  assert.equal((await handle(new URL('../assets', preview.previewUrl!).href)).status, 404);
  assert.equal((await handle(new URL('../.env', preview.previewUrl!).href)).status, 403);
  assert.equal((await handle(new URL('./evil-link.txt', preview.previewUrl!).href)).status, 403);
  assert.equal((await handle(new URL('./evil-dir/secret.txt', preview.previewUrl!).href)).status, 403);

  // 2. External HTML file is scoped to its own directory.
  const externalPreview = await access.preview(workspace.id, join(outside, 'page.htm'));
  assert.equal(externalPreview.kind, 'html');
  assert.ok(externalPreview.previewUrl);
  const extHelper = await handle(new URL('./helper.js', externalPreview.previewUrl!).href);
  assert.equal(extHelper.status, 200);
  assert.equal(extHelper.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(await extHelper.text(), 'window.__loaded = true;');

  // 3. Changing workspace identity or resetting access invalidates active preview sessions.
  setWorkspace({ ...workspace, cwd: outside });
  assert.equal((await handle(new URL('./style.css', preview.previewUrl!).href)).status, 404);
  access.reset();
  assert.equal((await handle(preview.previewUrl!)).status, 404);
});

test('HTML message attachments classify as html and register inline previews', async () => {
  const registry = new HtmlPreviewRegistry();
  const html = '<!doctype html><body><p>Attached report</p></body>';
  const preview = await attachmentPreview({
    blockIndex: 0,
    ref: { id: 'att-1', name: 'report.html' },
    mime: 'text/html',
    encoding: 'utf8',
    data: html,
  }, (name, bytes) => registry.registerInline(name, bytes));
  assert.equal(preview.kind, 'html');
  assert.equal(preview.mime, 'text/html');
  assert.equal(preview.text, html);
  assert.ok(preview.previewUrl?.startsWith(`${HTML_PREVIEW_SCHEME}://`));
  const res = await registry.handleRequest(new Request(preview.previewUrl!), async () => ({ ok: false, status: 404 }));
  assert.equal(res.status, 200);
  assert.equal(await res.text(), html);
});

test('index.html CSP allows lectern-preview frames while keeping the main renderer locked down', async () => {
  const indexHtml = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(indexHtml, /frame-src[^;]*lectern-preview:/);
  assert.match(indexHtml, /script-src 'self'/);
  assert.match(indexHtml, /font-src 'self'/);
  assert.match(indexHtml, /object-src 'none'/);
});
