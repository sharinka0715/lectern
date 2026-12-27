// Offline desktop e2e for Plan B HTML preview (`lectern-preview://`):
// default rendered view, relative CSS/ESM/fetch/image subresources, external CDN allowed by default,
// cross-origin isolation from main renderer & window.desktop, secret blocking, in-frame relative links,
// external link routing to shell.openExternal, live reload, source toggle, and line-cited source open.
import assert from 'node:assert/strict';
import http from 'node:http';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { _electron as electron, resizeWindow } from './fixtures/electron.mjs';

const profile = await mkdtemp(path.join(tmpdir(), 'lectern-html-preview-e2e-'));
const results = path.resolve('test-results');
await mkdir(results, { recursive: true });
const env = { ...process.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_NODE_BINARY: process.execPath };
delete env.ELECTRON_RUN_AS_NODE;
delete env.LECTERN_DEV_URL;

// Local loopback server standing in for an external CDN (no real internet needed).
const cdnRequests = [];
const cdnServer = http.createServer((req, res) => {
  cdnRequests.push(req.url);
  if (req.url === '/cdn-widget.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
    res.end('window.__cdnReady = "CDN_OK"; document.getElementById("cdn-status").textContent = "CDN_OK";');
    return;
  }
  res.writeHead(404);
  res.end('not found');
});
await new Promise(resolve => cdnServer.listen(0, '127.0.0.1', resolve));
const cdnOrigin = `http://127.0.0.1:${cdnServer.address().port}`;

const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+paWQAAAAASUVORK5CYII=', 'base64');

let app;
try {
  app = await electron.launch({ args: ['.', '--demo'], env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  await page.locator('.message-assistant').first().waitFor();
  await resizeWindow(app, page, 1360, 900);

  const { file, sessionId, cwd } = await page.evaluate(async () => {
    const [ws] = await window.desktop.listWorkspaces();
    const [session] = (await window.desktop.discover(ws.id)).sessions;
    return { file: session.path, cwd: ws.cwd, sessionId: session.id };
  });

  await mkdir(path.join(cwd, 'reports'), { recursive: true });
  await mkdir(path.join(cwd, 'assets'), { recursive: true });
  await writeFile(path.join(cwd, '.env'), 'TOP_SECRET=do-not-leak\n');
  await writeFile(path.join(cwd, 'assets/dot.png'), png1x1);
  await writeFile(path.join(cwd, 'assets/data.json'), JSON.stringify({ metric: 98.6, label: '准确率' }));
  await writeFile(path.join(cwd, 'reports/style.css'), 'body { font-family: sans-serif; padding: 20px; } #title { color: rgb(29, 78, 216); }');
  await writeFile(path.join(cwd, 'reports/app.js'), `
const res = await fetch('../assets/data.json');
const json = await res.json();
document.getElementById('data-status').textContent = json.label + ':' + json.metric;

const secretRes = await fetch('../.env');
document.getElementById('secret-status').textContent = 'env:' + secretRes.status;

let parentBlocked = false;
try {
  void window.parent.document.title;
} catch {
  parentBlocked = true;
}
const hasDesktop = typeof window.desktop !== 'undefined';
document.getElementById('isolation-status').textContent =
  parentBlocked && !hasDesktop ? 'ISOLATED_OK' : 'LEAKED';
`);
  await writeFile(path.join(cwd, 'reports/page2.html'), `<!doctype html>
<html><body><h1 id="page2-heading">第二页详情</h1><a id="back-link" href="./index.html">返回首页</a></body></html>`);

  const renderIndex = heading => `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>HTML 预览报告</title>
  <link rel="stylesheet" href="./style.css" />
</head>
<body>
  <h1 id="title">${heading}</h1>
  <div id="data-status">loading</div>
  <div id="cdn-status">loading</div>
  <div id="secret-status">loading</div>
  <div id="isolation-status">loading</div>
  <img id="dot" src="../assets/dot.png" alt="dot" width="24" height="24" />
  <p><a id="next-page" href="./page2.html">查看第二页</a> · <a id="ext-link" href="https://example.com/lectern-html-preview">打开外链</a> · <a id="ext-blank" target="_blank" href="https://example.com/lectern-html-blank">新窗口外链</a></p>
  <script type="module" src="./app.js"></script>
  <script src="${cdnOrigin}/cdn-widget.js"></script>
</body>
</html>`;
  await writeFile(path.join(cwd, 'reports/index.html'), renderIndex('评测报告 v1'));

  // Intercept shell.openExternal in the main process to verify external links without launching a real browser.
  await app.evaluate(({ shell }) => {
    globalThis.__openedExternalUrls = [];
    shell.openExternal = async url => { globalThis.__openedExternalUrls.push(url); };
  });

  const user = { uuid: randomUUID(), sessionId, cwd, type: 'user', message: { role: 'user', content: '打开 HTML 报告看看' } };
  const assistant = { uuid: randomUUID(), parentUuid: user.uuid, sessionId, cwd, type: 'assistant', message: {
    role: 'assistant', id: randomUUID(), stop_reason: 'end_turn',
    content: '报告已生成：reports/index.html（关键样式见 reports/index.html:6）。',
  } };
  await appendFile(file, `${JSON.stringify(user)}\n${JSON.stringify(assistant)}\n`);

  const reply = page.locator('.message-assistant').filter({ hasText: '报告已生成' });
  await reply.waitFor();
  await page.waitForFunction(() => {
    const el = document.querySelector('.message-assistant [data-file-path="reports/index.html"]');
    return !!el && !el.hasAttribute('data-file-pending');
  });

  // 1. Opening an HTML file defaults to Rendered Preview in a cross-origin lectern-preview:// iframe.
  await reply.getByRole('button', { name: 'reports/index.html', exact: true }).click();
  const drawer = page.locator('aside.side-panel .artifact-drawer:visible');
  await drawer.waitFor();
  const iframe = drawer.locator('iframe.artifact-html');
  await iframe.waitFor();
  assert.equal(await drawer.getAttribute('data-artifact-kind'), 'html');
  const iframeSrc = await iframe.getAttribute('src');
  assert.match(iframeSrc ?? '', /^lectern-preview:\/\/[a-f0-9]{32}\/reports\/index\.html$/);
  assert.equal(await iframe.getAttribute('sandbox'), 'allow-scripts allow-same-origin allow-forms allow-popups');

  // Verify relative CSS, ES module fetch, image, external CDN, secret blocking, and cross-origin isolation.
  const frame = page.frameLocator('iframe.artifact-html');
  await frame.locator('#title').filter({ hasText: '评测报告 v1' }).waitFor();
  await frame.locator('#data-status').filter({ hasText: '准确率:98.6' }).waitFor();
  await frame.locator('#cdn-status').filter({ hasText: 'CDN_OK' }).waitFor();
  await frame.locator('#secret-status').filter({ hasText: 'env:403' }).waitFor();
  await frame.locator('#isolation-status').filter({ hasText: 'ISOLATED_OK' }).waitFor();
  assert.equal(await frame.locator('#title').evaluate(el => getComputedStyle(el).color), 'rgb(29, 78, 216)');
  assert.equal(await frame.locator('#dot').evaluate(img => img.complete && img.naturalWidth === 1), true);
  assert.ok(cdnRequests.includes('/cdn-widget.js'), 'external CDN request succeeded inside preview iframe');

  await page.screenshot({ path: path.join(results, 'html-preview-e2e.png') });

  // 2. Main Lectern renderer still cannot fetch the external CDN URL or load an external iframe.
  const mainCdnCountBefore = cdnRequests.length;
  const mainBlocked = await page.evaluate(async url => {
    try { await fetch(url); return false; } catch { return true; }
  }, `${cdnOrigin}/cdn-widget.js`);
  assert.equal(mainBlocked, true, 'main Lectern window stays offline');
  await page.evaluate(url => new Promise(resolve => {
    const f = document.createElement('iframe');
    f.src = url;
    f.onload = f.onerror = () => { f.remove(); resolve(); };
    document.body.appendChild(f);
    setTimeout(() => { f.remove(); resolve(); }, 400);
  }), `${cdnOrigin}/cdn-widget.js`);
  assert.equal(cdnRequests.length, mainCdnCountBefore, 'main window cannot frame external HTTP URLs');

  // 3. Relative link navigates inside the same preview iframe.
  await frame.locator('#next-page').click();
  await frame.locator('#page2-heading').filter({ hasText: '第二页详情' }).waitFor();

  // 4. Reload button fetches updated HTML from disk.
  await writeFile(path.join(cwd, 'reports/index.html'), renderIndex('评测报告 v2'));
  await drawer.getByRole('button', { name: '重新读取', exact: true }).click();
  await frame.locator('#title').filter({ hasText: '评测报告 v2' }).waitFor();

  // 5. External links (plain and target=_blank) open via shell.openExternal and keep the preview iframe intact.
  await frame.locator('#ext-link').click();
  await frame.locator('#ext-blank').click();
  await page.waitForTimeout(300);
  const opened = await app.evaluate(() => globalThis.__openedExternalUrls);
  assert.deepEqual(opened, ['https://example.com/lectern-html-preview', 'https://example.com/lectern-html-blank']);
  assert.equal(await frame.locator('#title').textContent(), '评测报告 v2');

  // 6. Toggle to Source view and back to Rendered Preview.
  const switchBtn = drawer.locator('[data-view-switch]');
  await switchBtn.click();
  const code = drawer.locator('pre.code-preview');
  await code.waitFor();
  assert.equal(await code.getAttribute('data-language'), 'xml');
  assert.match(await code.textContent(), /评测报告 v2/);
  assert.equal(await iframe.count(), 0);
  await switchBtn.click();
  await iframe.waitFor();
  await frame.locator('#title').filter({ hasText: '评测报告 v2' }).waitFor();

  // 7. Line-cited link opens directly in Source view focused on line 6.
  const tabs = page.locator('aside.side-panel .side-tabs .chat-tab');
  while (await tabs.count()) await tabs.first().locator('.chat-tab-close').click();
  await page.locator('aside.side-panel').waitFor({ state: 'detached' });
  await reply.getByRole('button', { name: 'reports/index.html:6', exact: true }).click();
  await drawer.locator('pre.code-preview').waitFor();
  assert.equal(await drawer.locator('.code-line[data-focus]').count(), 1);
  assert.equal(await drawer.locator('iframe.artifact-html').count(), 0);

  console.log('PASS: HTML preview rendered by default with relative subresources, external CDN, cross-origin isolation, secret blocking, reload, external link routing, and source toggle.');
} finally {
  await app?.close();
  await new Promise(resolve => cdnServer.close(resolve));
  await rm(profile, { recursive: true, force: true });
}
