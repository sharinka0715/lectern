// Run after npm run build. An optional first argument selects a packaged Electron executable.
// The activity card floats over the conversation at the top right: opening it does not move or narrow the
// conversation, the input box or the jump button, and the line being read stays where it was. It stays open on a
// press on the conversation or Escape, until its own button or the pane's activity button folds it. Folded, its pill
// does not lie over the ends of the lines. Its entrance plays once: not again when its tab shows again. Saved history
// only, no CLI runs. Screenshots in test-results/activity-float/.
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';

const output = path.resolve('test-results', 'activity-float');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-activity-float-')));
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile'), claudeDir = path.join(root, 'config'), home = path.join(root, 'home'), folder = path.join(root, 'notes');
// Long replies: a narrower column wraps them into more lines.
const reply = (name, i) => `${name} 回复 ${i}：` + '这一段文字足够长，正文列变窄时会折成更多行，让对话可以滚动。'.repeat(5 + (i % 4));

/** A saved conversation of `turns` prompts and replies; `minute` orders them in the sidebar. */
async function conversation(name, turns, minute) {
  const project = path.join(claudeDir, 'projects', folder.replace(/[^a-z0-9-]/gi, '-'));
  await mkdir(project, { recursive: true });
  const sessionId = randomUUID(), rows = [];
  let parentUuid = null;
  for (let i = 0; i < turns; i++) for (const role of ['user', 'assistant']) {
    const uuid = randomUUID(), timestamp = new Date(Date.UTC(2026, 0, 1, 0, minute) + rows.length * 1000).toISOString();
    const message = role === 'user' ? { role, content: `${name} 问题 ${i}` }
      : { role, id: uuid, content: [{ type: 'text', text: reply(name, i) }], stop_reason: 'end_turn' };
    rows.push(JSON.stringify({ type: role, uuid, parentUuid, sessionId, cwd: folder, timestamp, message }));
    parentUuid = uuid;
  }
  await writeFile(path.join(project, `${sessionId}.jsonl`), rows.join('\n') + '\n');
  return { sessionId, name };
}

for (const dir of [folder, profile, home]) await mkdir(dir, { recursive: true });
// A repository with a new file: the card has something to show, so it folds into its pill.
execFileSync('git', ['init', '-q'], { cwd: folder, env: { ...process.env, HOME: home } });
await writeFile(path.join(folder, 'notes.md'), '笔记\n');
const long = await conversation('LONG', 40, 1), other = await conversation('OTHER', 3, 2);
await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([{ id: 'notes', name: '笔记', kind: 'local', cwd: folder }]));
const env = { ...privateServer.env, HOME: home, LECTERN_LOCALE: 'zh-CN', CLAUDE_CONFIG_DIR: claudeDir, LECTERN_USER_DATA: profile,
  LECTERN_LOG_DIR: path.join(output, 'diagnostics'), LECTERN_DIAGNOSTIC_CONTENT: '0' };
delete env.ELECTRON_RUN_AS_NODE; delete env.LECTERN_DEV_URL;

let app, page;
const errors = [];
const pane = () => page.locator('.desk-pane[data-view="primary"]');
const row = chat => page.locator(`.session-row[data-session-id="${chat.sessionId}"]`);
const tab = chat => page.locator('.window-tabs').getByRole('tab', { name: `${chat.name} 问题 0`, exact: true });
const card = () => pane().locator('.activity-float');
const pill = () => pane().locator('.activity-float-pill');
const activityButton = () => pane().getByRole('button', { name: '查看会话活动', exact: true });
/** The stage's mark, the conversation column, the input box and the card (once the card's entrance is over and
 * nothing has moved for two frames). The column's margins are within the conversation's scrolling box. */
const layout = () => page.evaluate(() => new Promise(resolve => {
  let previous;
  const measure = () => {
    const stage = document.querySelector('.desk-pane[data-view="primary"] .conversation-stage');
    const box = selector => { const rect = stage.querySelector(selector)?.getBoundingClientRect(); return rect && { left: rect.left, right: rect.right, width: rect.width }; };
    const scroll = stage.querySelector('.conversation-scroll'), view = scroll.getBoundingClientRect(), float = stage.querySelector('.activity-float');
    const now = { mark: stage.dataset.activity ?? null, column: box('.conversation'), composer: box('form.composer'), card: box('.activity-float'), latest: box('.scroll-latest'), pill: box('.activity-float-pill'),
      compact: !!stage.querySelector('.activity-float-pill[data-compact]'),
      view: { left: view.left, right: view.left + scroll.clientWidth }, moving: float?.getAnimations().length ?? 0 };
    if (!now.moving && JSON.stringify(now) === JSON.stringify(previous)) resolve(now);
    else { previous = now; requestAnimationFrame(measure); }
  };
  requestAnimationFrame(measure);
}));
/** The message at the bottom edge of the visible conversation (the top of the input area), as the conversation
 * itself keeps it while the reader is in older messages: under the middle of the view, 6 px above the edge. */
const bottomMessage = () => page.evaluate(() => {
  const scroll = document.querySelector('.desk-pane[data-view="primary"] .conversation-scroll'), view = scroll.getBoundingClientRect();
  const edge = document.querySelector('.desk-pane[data-view="primary"] .composer-area').getBoundingClientRect().top;
  const message = document.elementFromPoint(view.left + view.width / 2, edge - 6)?.closest('.message');
  return message && { id: message.dataset.messageId, text: message.textContent.slice(0, 12), offset: edge - message.getBoundingClientRect().top };
});
/** Where that message is now, against the same edge. */
const offsetOf = place => page.evaluate(id => {
  const edge = document.querySelector('.desk-pane[data-view="primary"] .composer-area').getBoundingClientRect().top;
  return edge - document.querySelector(`.desk-pane[data-view="primary"] .message[data-message-id="${CSS.escape(id)}"]`).getBoundingClientRect().top;
}, place.id);
/** Entrances the card and the search bar started (their own animations, not those of the dots inside) since the last call. */
const watchEntrances = () => page.evaluate(() => {
  if (!window.lecternEntrances) document.addEventListener('animationstart', event => {
    const which = event.target.matches?.('.activity-float') ? 'card' : event.target.matches?.('.conversation-search') ? 'search' : '';
    if (which) window.lecternEntrances.push(`${which}:${event.animationName}`);
  }, true);
  window.lecternEntrances = [];
});
const entrances = () => page.evaluate(() => window.lecternEntrances.splice(0));
const reducedMotion = () => page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);

const results = {};
try {
  app = await _electron.launch({ executablePath: process.argv[2], args: process.argv[2] ? [] : ['.'], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  await resizeWindow(app, page, 1440, 900);
  // The widest column: the card cannot fit beside it, so it stays folded until asked for.
  await page.evaluate(() => {
    const key = 'lectern.desktop.preferences.v1';
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? '{}'), conversationWidth: 1200 }));
  });
  await page.reload();
  for (const chat of [other, long]) { await row(chat).click(); await tab(chat).waitFor(); }
  await pane().locator('article.message-assistant', { hasText: 'LONG 回复 39：' }).waitFor();
  await page.getByRole('button', { name: '收起侧栏', exact: true }).click();
  await resizeWindow(app, page, 1470, 900);
  await pill().waitFor();
  const centered = await layout();
  assert.equal(centered.mark, null, 'folded: nothing to keep clear of');
  assert.equal(centered.column.width, 1200, `the set width: ${JSON.stringify(centered)}`);
  assert.ok(Math.abs((centered.column.left - centered.view.left) - (centered.view.right - centered.column.right)) <= 1, `centered: ${JSON.stringify(centered)}`);

  // Reading older messages, the card opens over the conversation: nothing under it moves.
  const box = await pane().locator('.conversation-scroll').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
  for (let left = 2400; left > 0; left -= 400) { await page.mouse.wheel(0, -400); await page.waitForTimeout(40); }
  await pane().getByRole('button', { name: '滚动到最新消息', exact: true }).waitFor();
  await layout();
  const read = await bottomMessage();
  assert.ok(read, 'a message at the bottom edge');
  await watchEntrances();
  // The card opens from its own pill (the pane's 活动 button is the side panel's 活动 tab, UI v3).
  await pill().click();
  await card().waitFor();
  const opened = await layout();
  results.opened = opened;
  assert.equal(opened.mark, null, `nothing on the stage: ${JSON.stringify(opened)}`);
  assert.deepEqual([opened.column, opened.composer], [centered.column, centered.composer], `the conversation and the input box stay: ${JSON.stringify(opened)}`);
  assert.ok(opened.card.left < opened.column.right, `the card is over the column: ${JSON.stringify(opened)}`);
  const middle = side => (side.left + side.right) / 2;
  assert.ok(Math.abs(middle(opened.latest) - middle(opened.column)) <= 1, `the jump button stays on the column: ${JSON.stringify(opened)}`);
  const kept = await offsetOf(read);
  results.reading = { message: read.text, before: read.offset, opened: kept };
  assert.ok(Math.abs(kept - read.offset) <= 1, `the line being read stays: ${read.offset} → ${kept}`);
  if (!await reducedMotion()) assert.deepEqual(await entrances(), ['card:float-in'], 'opening plays the entrance');
  await page.screenshot({ path: path.join(output, 'open.png') });

  // Another tab and back: the card is there as it was, its entrance not played again.
  await tab(other).click();
  await pane().locator('article.message-assistant', { hasText: 'OTHER 回复 2：' }).waitFor();
  await entrances();
  await tab(long).click();
  await card().waitFor();
  const back = await card().evaluate(node => ({ running: node.getAnimations().map(animation => animation.animationName), enter: node.hasAttribute('data-enter') }));
  assert.deepEqual(back, { running: [], enter: false }, 'back on its tab: no entrance');
  assert.deepEqual((await layout()).column, centered.column);
  assert.deepEqual(await entrances(), [], 'back on its tab: no entrance started');
  // The search bar, also over the conversation: its entrance as it opens, not again when its tab shows again.
  await pane().locator('.conversation-scroll').focus();
  await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+F`);
  await pane().locator('.conversation-search').waitFor();
  // Once its entrance is over (the mark goes when it ends).
  await page.waitForFunction(() => !document.querySelector('.conversation-search[data-enter]'));
  if (!await reducedMotion()) assert.deepEqual(await entrances(), ['search:float-in'], 'the search bar plays its entrance');
  await tab(other).click();
  await pane().locator('article.message-assistant', { hasText: 'OTHER 回复 2：' }).waitFor();
  await tab(long).click();
  await pane().locator('.conversation-search').waitFor();
  assert.deepEqual(await pane().locator('.conversation-search').evaluate(node => node.getAnimations().map(animation =>
    `${animation.constructor.name}:${animation.animationName ?? animation.transitionProperty}`)), [], 'back: the bar is still');
  assert.deepEqual(await entrances(), [], 'back on its tab: neither entrance started');
  await pane().getByRole('button', { name: '关闭搜索', exact: true }).click();
  await pane().locator('.conversation-search').waitFor({ state: 'detached' });

  // Folded: the column is centered at its set width again, the line being read still in its place.
  const before = await bottomMessage();
  await card().getByRole('button', { name: '收起会话活动', exact: true }).click();
  await pill().waitFor();
  const folded = await layout();
  assert.equal(folded.mark, null);
  assert.equal(folded.column.width, 1200, JSON.stringify(folded));
  assert.ok(Math.abs((folded.column.left - folded.view.left) - (folded.view.right - folded.column.right)) <= 1, `centered again: ${JSON.stringify(folded)}`);
  const after = await offsetOf(before);
  results.reading.folded = { message: before.text, before: before.offset, after };
  assert.ok(Math.abs(after - before.offset) <= 1, `the line being read stays: ${before.offset} → ${after}`);
  // The folded pill does not lie over the ends of the lines: here only its icon fits beside them; wider, all of it.
  assert.ok(folded.compact && folded.pill.left >= folded.column.right, `the pill is an icon beside the lines: ${JSON.stringify(folded)}`);
  await resizeWindow(app, page, 1600, 900);
  const wide = await layout();
  results.pill = { narrow: folded.pill, wide: wide.pill };
  assert.ok(!wide.compact && wide.pill.left >= wide.column.right, `with room the whole pill shows, beside the lines: ${JSON.stringify(wide)}`);

  // A narrow window: the same, over the conversation, which keeps its column.
  await resizeWindow(app, page, 900, 900);
  const narrow = await layout();
  assert.ok(narrow.compact && narrow.pill.left >= narrow.column.right, `the pill beside the lines: ${JSON.stringify(narrow)}`);
  await pill().click();
  await card().waitFor();
  const over = await layout();
  results.narrow = over;
  assert.equal(over.mark, null, JSON.stringify(over));
  assert.deepEqual(over.column, narrow.column, 'the conversation does not move for the card');
  await page.screenshot({ path: path.join(output, 'narrow.png') });
  // A press inside it, on the conversation (inside the column's left part: the turn rail is in the margin, the card at
  // the right) or Escape: it stays.
  await card().locator('.activity-float-repo').click();
  const view = await pane().locator('.conversation-scroll').boundingBox();
  await page.mouse.click(over.column.left + 30, view.y + view.height / 2);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  assert.equal(await card().count(), 1, 'the card stays until folded');
  // The pane's 活动 button opens and closes the conversation's 活动 tab in the side panel; the card stays as it is.
  const side = page.locator('aside.side-panel');
  assert.equal(await activityButton().getAttribute('aria-pressed'), 'false');
  await activityButton().click();
  await side.locator('.side-tabs .chat-tab[data-shown] .chat-tab-title', { hasText: '活动' }).waitFor();
  assert.equal(await activityButton().getAttribute('aria-pressed'), 'true');
  assert.equal(await card().count(), 1, 'the side panel leaves the card open');
  await activityButton().click();
  await side.waitFor({ state: 'detached' });
  assert.equal(await activityButton().getAttribute('aria-pressed'), 'false', 'a second press closes the 活动 tab');
  assert.equal(await card().count(), 1, 'and the card is still there');
  // Only its own keys fold and open the card.
  await card().getByRole('button', { name: '收起会话活动', exact: true }).click();
  await pill().waitFor();
  await pill().click();
  await card().waitFor();
  assert.deepEqual((await layout()).column, narrow.column);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ success: true, output, results }));
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  await app?.close().catch(() => {});
  privateServer.killAll();
  await rm(root, { recursive: true, force: true });
}
