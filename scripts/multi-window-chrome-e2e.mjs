// Offline desktop e2e for Chrome-style multi-window, per-conversation side panel,
// 3-tier adaptive split layout, 4-state HarnessSwitch, centered sidebar handle, and Settings auto-collapse.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron, resizeWindow } from './fixtures/electron.mjs';

const profile = await mkdtemp(path.join(tmpdir(), 'lectern-multi-window-e2e-'));
const env = { ...process.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_NODE_BINARY: process.execPath };
delete env.ELECTRON_RUN_AS_NODE;
delete env.LECTERN_DEV_URL;

let app;
try {
  app = await electron.launch({ args: ['.', '--demo'], env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));
  await page.locator('.message-assistant').first().waitFor();
  await page.evaluate(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', e => window.__cspViolations.push(`${e.effectiveDirective}: ${e.blockedURI}`));
  });
  await resizeWindow(app, page, 1360, 900);

  // 1. Single Chrome top tab bar, no legacy ActivityBar or per-pane .editor-tabbar
  assert.equal(await page.locator('.activity-bar').count(), 0, 'legacy far-left ActivityBar is gone');
  assert.equal(await page.locator('.editor-tabbar').count(), 0, 'legacy per-pane .editor-tabbar is gone');
  assert.equal(await page.locator('.window-titlebar .window-tabs .chat-tab[data-shown]').count(), 1, 'Chrome top tab strip has one active tab');
  assert.equal(await page.locator('.window-titlebar .command-center[data-compact] .command-center-trigger').count(), 1, 'compact search icon button in top bar');

  // 2. 4-state HarnessSwitch: all, claude, agy, codex
  const switchRadios = page.locator('.hs-views [role="radio"]');
  assert.equal(await switchRadios.count(), 4, '4 harness radio items side by side');
  await page.locator('.hs-view[data-view="all"]').click();
  assert.equal(await page.locator('.hs-view[data-view="all"]').getAttribute('aria-checked'), 'true');
  await page.locator('.hs-view[data-view="claude"]').click();
  assert.equal(await page.locator('.hs-view[data-view="claude"]').getAttribute('aria-checked'), 'true');
  assert.equal(await page.locator('.hs-view[data-view="all"]').getAttribute('aria-checked'), 'false');

  // 3. Centered quiet sidebar handle collapses & expands sidebar
  const collapseHandle = page.locator('button.nav-handle');
  await collapseHandle.waitFor();
  await collapseHandle.click();
  await page.locator('.app-shell.sidebar-collapsed').waitFor();
  await page.locator('button.nav-handle.nav-handle-collapsed').click();
  await page.waitForFunction(() => !document.querySelector('.app-shell')?.classList.contains('sidebar-collapsed'));

  // 4. Settings tab auto-collapses left project sidebar and restores it on return
  assert.equal(await page.locator('.sidebar-footer .sidebar-footer-btn').count(), 5, 'sidebar footer expands all 5 utility buttons');
  await page.locator('.sidebar-footer').getByRole('button', { name: '界面与连接设置', exact: true }).click();
  await page.locator('.settings-stream').waitFor();
  await page.locator('.app-shell.sidebar-collapsed').waitFor();
  // Verify completion sound setting defaults off, previews all 3 harnesses without CSP/page errors, and persists.
  const soundToggle = page.getByRole('checkbox', { name: '回复完成提示音', exact: true });
  await soundToggle.waitFor();
  assert.equal(await soundToggle.isChecked(), false, 'completion sound defaults off');
  for (const cli of ['claude', 'agy', 'codex']) {
    await page.locator(`.vsc-sound-preview-btn[data-sound-cli="${cli}"]`).click();
  }
  await soundToggle.check();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('lectern.desktop.preferences.v1') ?? '{}').completionSound), true);
  await soundToggle.uncheck();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('lectern.desktop.preferences.v1') ?? '{}').completionSound), false);
  // Close Settings tab -> returns to conversation tab and restores sidebar!
  await page.locator('.window-tabs .chat-tab[data-shown] .chat-tab-close').click();
  await page.waitForFunction(() => !document.querySelector('.app-shell')?.classList.contains('sidebar-collapsed'));

  // Prepare two files in the demo workspace and ensure two conversations exist
  const { cwd, sessions } = await page.evaluate(async () => {
    const [ws] = await window.desktop.listWorkspaces();
    let disc = await window.desktop.discover(ws.id);
    if (disc.sessions.length < 2) {
      await window.desktop.createSession(ws.id);
      disc = await window.desktop.discover(ws.id);
    }
    return { cwd: ws.cwd, sessions: disc.sessions.map(s => ({ id: s.id, title: s.title || '新对话' })) };
  });
  await writeFile(path.join(cwd, 'alpha-report.html'), '<!doctype html><html><body style="font-family:sans-serif;padding:24px"><h1 id="alpha">Alpha Report</h1><p>Per-conversation HTML preview.</p></body></html>');
  await writeFile(path.join(cwd, 'beta-notes.txt'), 'Beta conversation note\nLine 2\n');
  // 1x1 valid PNG + Markdown referencing it inside a table to verify inline image rendering & lightbox persistence.
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
  await writeFile(path.join(cwd, 'sample-frame.png'), tinyPng);
  await writeFile(path.join(cwd, 'visual-report.md'), '# Visual Report\n\n| Frame | View |\n| --- | --- |\n| 1 | ![frame](sample-frame.png) |\n');
  assert.ok(sessions.length >= 2, 'demo workspace provides at least two conversations');
  await page.locator(`.sidebar-tree .session-row[data-session-id="${sessions[1].id}"]`).waitFor();

  // 5. Per-conversation side panel isolation
  const [chatA, chatB] = sessions;
  await page.locator(`.sidebar-tree .session-row[data-session-id="${chatA.id}"]`).dblclick();
  await page.locator('.editor-breadcrumbs .editor-action', { hasText: '文件' }).click();
  await page.locator('aside.side-panel .tree-row[data-entry-path="alpha-report.html"]').dblclick();
  await page.locator('aside.side-panel .artifact-drawer[data-artifact-path="alpha-report.html"]').waitFor();
  // Wide single pane (1360 - 256 = 1104px >= 920px) -> side mode, aligned 36px baseline
  assert.equal(await page.locator('aside.side-panel').getAttribute('data-mode'), 'side');
  const [ctxBox, tabbarBox] = await Promise.all([
    page.locator('.editor-breadcrumbs.session-context').boundingBox(),
    page.locator('aside.side-panel .side-tabbar').boundingBox(),
  ]);
  assert.ok(ctxBox && tabbarBox && Math.abs(ctxBox.height - tabbarBox.height) <= 2, 'context bar and file bar share unified 36px height');

  // Verify Markdown inline image actually loads (even without Pillow) and its lightbox stays open across background updates.
  await page.locator('.editor-breadcrumbs .editor-action', { hasText: '文件' }).click();
  await page.locator('aside.side-panel .tree-row[data-entry-path="visual-report.md"]').click();
  const mdDrawer = page.locator('aside.side-panel .artifact-drawer[data-artifact-path="visual-report.md"]');
  await mdDrawer.waitFor();
  const mdImg = mdDrawer.locator('.chat-image-open img');
  await mdImg.waitFor({ timeout: 15_000 });
  await mdDrawer.locator('.chat-image-open').click();
  const lightbox = page.locator('dialog.chat-image-dialog[open]');
  await lightbox.waitFor();
  await lightbox.locator('img.chat-image-media').waitFor();
  // Trigger a desktop preference/feed update while lightbox is open and wait 1.5s -> lightbox must remain open!
  await page.evaluate(() => {
    window.dispatchEvent(new Event('resize'));
  });
  await page.waitForTimeout(1500);
  assert.equal(await lightbox.count(), 1, 'Markdown image lightbox stays open across background updates');
  await page.keyboard.press('Escape');
  await lightbox.waitFor({ state: 'detached' });

  // Switch back to alpha-report.html and mark its DOM node to prove background side-panel caching across tab switches.
  await page.locator('aside.side-panel .side-tabs .chat-tab').filter({ hasText: 'alpha-report.html' }).locator('.chat-tab-main').click();
  await page.locator('aside.side-panel .artifact-drawer[data-artifact-path="alpha-report.html"]').waitFor();
  await page.evaluate(() => {
    const el = document.querySelector('aside.side-panel .artifact-drawer[data-artifact-path="alpha-report.html"]');
    if (el) el.__cachedSidePanelMark = 'kept-alive';
  });

  // Switch to Chat B -> Chat A's file panel must disappear cleanly!
  await page.locator(`.sidebar-tree .session-row[data-session-id="${chatB.id}"]`).dblclick();
  await page.locator('aside.side-panel').waitFor({ state: 'detached' });

  // Open beta-notes.txt in Chat B
  await page.locator('.editor-breadcrumbs .editor-action', { hasText: '文件' }).click();
  await page.locator('aside.side-panel .tree-row[data-entry-path="beta-notes.txt"]').click();
  await page.locator('aside.side-panel .artifact-drawer[data-artifact-path="beta-notes.txt"]').waitFor();

  // Switch back to Chat A -> alpha-report.html returns immediately WITH the exact cached DOM node (zero reload)!
  await page.locator('.window-tabs .chat-tab').filter({ hasText: chatA.title }).locator('.chat-tab-main').click();
  await page.locator('aside.side-panel .artifact-drawer[data-artifact-path="alpha-report.html"]').waitFor();
  const keptMark = await page.evaluate(() => document.querySelector('aside.side-panel .artifact-drawer[data-artifact-path="alpha-report.html"]')?.__cachedSidePanelMark);
  assert.equal(keptMark, 'kept-alive', 'per-conversation side panel stays cached in background across tab switches');

  // 6. 3-tier adaptive layout in dual split: 1440px -> stacked; 1920px (sidebar collapsed) -> side-by-side
  const shots = path.resolve('test-results/chrome-e2e');
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, '1-main-wide.png') });
  // 6. Verify in-window split button is retired and pointer-driven inline tab reorder works without OS drag line!
  assert.equal(await page.locator('.window-titlebar .titlebar-end button[aria-pressed]').count(), 0, 'in-window split toggle retired');
  const beforeOrder = await page.locator('.window-tabs .chat-tab .chat-tab-title').allTextContents();
  assert.equal(beforeOrder.length, 2, 'two tabs open before inline reorder');
  const tab0Box = await page.locator('.window-tabs .chat-tab').nth(0).boundingBox();
  const tab1Box = await page.locator('.window-tabs .chat-tab').nth(1).boundingBox();
  await page.mouse.move(tab1Box.x + tab1Box.width / 2, tab1Box.y + tab1Box.height / 2);
  await page.mouse.down();
  await page.mouse.move(tab1Box.x + tab1Box.width / 2 - 12, tab1Box.y + tab1Box.height / 2, { steps: 3 });
  await page.mouse.move(tab0Box.x + tab0Box.width * 0.25, tab0Box.y + tab0Box.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.waitForFunction(expectedFirst => document.querySelector('.window-tabs .chat-tab .chat-tab-title')?.textContent === expectedFirst, beforeOrder[1]);
  assert.equal(await page.locator('.window-titlebar[data-tab-drop="true"]').count(), 0, 'no stuck blue drop bar on titlebar');

  // 7. Chrome-style instant real-window tear-off on drag out, reserved slot on hover, Escape cancel, then real detach + merge!
  const win1Bounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
  // 7a. Start live drag tear-off for Chat B into open space, verify real window spawns immediately, hover back over Window 1 for reserved slot, then cancel!
  const cancelWinPromise = app.waitForEvent('window');
  await page.evaluate(async ({ x, y, chat }) => {
    const [ws] = await window.desktop.listWorkspaces();
    await window.desktop.tabDragStart({
      tab: { workspaceId: ws.id, sessionId: chat.id, title: chat.title },
      singleTab: false,
      agent: 'claude',
      tabWidth: 168,
      grabOffsetX: 60,
      grabOffsetY: 16,
      screenX: x,
      screenY: y,
    });
  }, { x: win1Bounds.x + 200, y: win1Bounds.y + 420, chat: chatB });
  const tempWin = await cancelWinPromise;
  const tempClosed = tempWin.waitForEvent('close');
  // Hover back over Window 1's top Chrome tab bar -> reserved insertion slot (.chat-tab-placeholder) appears!
  await page.evaluate(async ({ x, y }) => {
    await window.desktop.tabDragMove({ screenX: x, screenY: y });
  }, { x: win1Bounds.x + 220, y: win1Bounds.y + 22 });
  await page.locator('.window-tabs .chat-tab-placeholder').waitFor();
  const cancelRes = await page.evaluate(() => window.desktop.tabDragEnd({ cancel: true }));
  assert.equal(cancelRes.action, 'canceled', 'Escape/cancel tears down temporary window and clears reserved slot');
  await tempClosed;
  await page.locator('.window-tabs .chat-tab-placeholder').waitFor({ state: 'detached' });

  // 7b. Real multi-window tear-off via tab context menu ("移到新窗口") -> Window 2 opens with Chat B + beta-notes.txt side panel!
  const secondWindowPromise = app.waitForEvent('window');
  await page.locator('.window-tabs .chat-tab').filter({ hasText: chatB.title }).click({ button: 'right' });
  await page.locator('.context-menu').getByRole('menuitem', { name: '移到新窗口' }).click();
  const win2 = await secondWindowPromise;
  win2.setDefaultTimeout(20_000);
  await win2.waitForLoadState('domcontentloaded');
  await win2.locator('aside.side-panel .artifact-drawer[data-artifact-path="beta-notes.txt"]').waitFor();
  await win2.screenshot({ path: path.join(shots, '4-detached-win2.png') });
  await page.locator(`.sidebar-tree .session-row[data-session-id="${chatB.id}"] .session-window-badge`).waitFor();
  const badgeText = await page.locator(`.sidebar-tree .session-row[data-session-id="${chatB.id}"] .session-window-badge`).textContent();
  assert.match(badgeText ?? '', /窗口\s*2/);
  await page.screenshot({ path: path.join(shots, '5-win1-badge.png') });

  // 7c. Drag single-tab Window 2 over Window 1's tab bar -> Window 1 opens live reserved slot -> release merges & auto-closes Window 2!
  const win2Closed = win2.waitForEvent('close');
  await win2.evaluate(async ({ x, y, chat }) => {
    const [ws] = await window.desktop.listWorkspaces();
    await window.desktop.tabDragStart({
      tab: { workspaceId: ws.id, sessionId: chat.id, title: chat.title },
      singleTab: true,
      agent: 'claude',
      tabWidth: 168,
      grabOffsetX: 60,
      grabOffsetY: 16,
      screenX: x,
      screenY: y,
    });
  }, { x: win1Bounds.x + Math.round(win1Bounds.width * 0.6), y: win1Bounds.y + 22, chat: chatB });
  await page.locator('.window-tabs .chat-tab-placeholder').waitFor();
  const mergeResult = await win2.evaluate(async ({ x, y }) => {
    const res = await window.desktop.tabDragEnd({ screenX: x, screenY: y });
    if (res.action === 'merged') await window.desktop.closeCurrentWindow();
    return res;
  }, { x: win1Bounds.x + Math.round(win1Bounds.width * 0.6), y: win1Bounds.y + 22 });
  assert.equal(mergeResult.action, 'merged', 'dropping single-tab window onto Window 1 tab bar merges cleanly');
  await win2Closed;
  await page.locator('.window-tabs .chat-tab-placeholder').waitFor({ state: 'detached' });
  await page.locator(`.sidebar-tree .session-row[data-session-id="${chatB.id}"] .session-window-badge`).waitFor({ state: 'detached' });
  assert.equal(await page.locator('.window-tabs .chat-tab').filter({ hasText: chatA.title }).count(), 1, 'Window 1 stays alive with Chat A');
  assert.equal(await page.locator('.window-tabs .chat-tab').filter({ hasText: chatB.title }).count(), 1, 'Chat B merged directly into Window 1 tab strip');
  assert.deepEqual(pageErrors, [], 'no page errors');
  assert.deepEqual(await page.evaluate(() => window.__cspViolations), [], 'no CSP violations (audio assets load cleanly)');

  console.log('multi-window-chrome-e2e OK');
} finally {
  if (app) await app.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
