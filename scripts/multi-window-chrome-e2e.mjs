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
  await resizeWindow(app, page, 1440, 900);
  await page.locator('.window-titlebar .titlebar-end button[aria-pressed]').click();
  await page.locator('.split-workspace.divided').waitFor();
  await page.waitForFunction(() => document.querySelector('.desk-pane[data-view="primary"] aside.side-panel')?.getAttribute('data-mode') === 'stack');
  await page.screenshot({ path: path.join(shots, '2-split-1440-stack.png') });

  // Collapse sidebar and widen to 1920px -> side-by-side inside split pane!
  await page.locator('button.nav-handle').click();
  await resizeWindow(app, page, 1920, 900);
  await page.waitForFunction(() => document.querySelector('.desk-pane[data-view="primary"] aside.side-panel')?.getAttribute('data-mode') === 'side');
  await page.screenshot({ path: path.join(shots, '3-split-1920-side.png') });
  // Exit split & expand sidebar back before multi-window tear-off test
  await page.locator('.window-titlebar .titlebar-end button[aria-pressed="true"]').click();
  await page.locator('button.nav-handle.nav-handle-collapsed').click();
  await resizeWindow(app, page, 1360, 900);

  // 7. Real multi-window tear-off via tab context menu ("移到新窗口")
  const secondWindowPromise = app.waitForEvent('window');
  await page.locator('.window-tabs .chat-tab').filter({ hasText: chatB.title }).click({ button: 'right' });
  await page.locator('.context-menu').getByRole('menuitem', { name: '移到新窗口' }).click();
  const win2 = await secondWindowPromise;
  win2.setDefaultTimeout(20_000);
  await win2.waitForLoadState('domcontentloaded');
  // Window 2 receives Chat B AND its beta-notes.txt side panel!
  await win2.locator('aside.side-panel .artifact-drawer[data-artifact-path="beta-notes.txt"]').waitFor();
  await win2.screenshot({ path: path.join(shots, '4-detached-win2.png') });
  // Window 1's sidebar displays the cross-window badge for Chat B!
  await page.locator(`.sidebar-tree .session-row[data-session-id="${chatB.id}"] .session-window-badge`).waitFor();
  const badgeText = await page.locator(`.sidebar-tree .session-row[data-session-id="${chatB.id}"] .session-window-badge`).textContent();
  assert.match(badgeText ?? '', /窗口\s*2/);
  await page.screenshot({ path: path.join(shots, '5-win1-badge.png') });

  // Drag-drop Window 2's sole tab onto Window 1's Chrome tab bar -> merges back into Window 1 & auto-closes Window 2!
  const win1Bounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getBounds());
  const win2Closed = win2.waitForEvent('close');
  const mergeResult = await win2.evaluate(async ({ x, y, chat }) => {
    const [ws] = await window.desktop.listWorkspaces();
    const res = await window.desktop.detachTabToWindow({
      tab: { workspaceId: ws.id, sessionId: chat.id, title: chat.title },
      screenX: x,
      screenY: y,
      fromDrag: true,
      singleTab: true,
    });
    if (res.action === 'merged') await window.desktop.closeCurrentWindow();
    return res;
  }, { x: win1Bounds.x + Math.round(win1Bounds.width * 0.6), y: win1Bounds.y + 20, chat: chatB });
  assert.equal(mergeResult.action, 'merged', 'dropping onto another window tab bar merges instead of opening a new window');
  await win2Closed;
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
