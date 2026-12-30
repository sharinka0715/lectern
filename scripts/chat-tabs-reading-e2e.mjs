// Run after npm run build. An optional first argument selects a packaged Electron executable.
// Conversation tabs keep the reader's place: a tab left while reading older messages comes back at the same message
// and offset (by a tab, Ctrl+Tab or the sidebar), also inside older pages loaded by scrolling up and after those pages
// were dropped (its folder saved meanwhile: a fresh read), and in another window when the tab moves there; a tab left
// at its latest message comes back at its latest message, the reply that came meanwhile included; a closed tab forgets.
// Switching back to a tab is seamless: its kept transcript shows again (the same elements, no frame without it).
// And while Claude Code and Antigravity conversations are both open, every tab shows its CLI's mark.
// Saved history only, no CLI runs. Screenshots in test-results/chat-tabs-reading/.
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { openKept } from './fixtures/tabs.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';
import { installCliStubs } from './fixtures/three-cli-samples.mjs';

const output = path.resolve('test-results', 'chat-tabs-reading');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-tab-reading-')));
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile'), claudeDir = path.join(root, 'config'), home = path.join(root, 'home');
const folders = { notes: path.join(root, 'notes'), other: path.join(root, 'other'), ag: path.join(root, 'ag') };
const reply = (name, i) => `${name} 回复 ${i}：` + '这一段文字足够长，好让对话可以滚动，也让每条回复占好几行。'.repeat(4 + (i % 3));

/** A saved conversation of `turns` prompts and replies in `cwd`; `minute` orders them in the sidebar. */
async function conversation(cwd, name, turns, minute) {
  const project = path.join(claudeDir, 'projects', cwd.replace(/[^a-z0-9-]/gi, '-'));
  await mkdir(project, { recursive: true });
  const sessionId = randomUUID(), file = path.join(project, `${sessionId}.jsonl`);
  let parentUuid = null, n = 0;
  const rows = (i, at) => ['user', 'assistant'].map(role => {
    const uuid = randomUUID(), timestamp = new Date(at + n++ * 1000).toISOString();
    const message = role === 'user' ? { role, content: `${name} 问题 ${i}` }
      : { role, id: uuid, content: [{ type: 'text', text: reply(name, i) }], stop_reason: 'end_turn' };
    const row = JSON.stringify({ type: role, uuid, parentUuid, sessionId, cwd, timestamp, message });
    parentUuid = uuid;
    return row;
  });
  const start = Date.UTC(2026, 0, 1, 0, minute);
  await writeFile(file, Array.from({ length: turns }, (_, i) => rows(i, start)).flat().join('\n') + '\n');
  return { sessionId, name, more: i => appendFile(file, rows(i, Date.UTC(2026, 0, 2)).join('\n') + '\n') };
}

for (const cwd of Object.values(folders)) await mkdir(cwd, { recursive: true });
await writeFile(path.join(folders.notes, 'notes.md'), '# Reading position fixture\n');
await mkdir(profile, { recursive: true }); await mkdir(home, { recursive: true });
// LONG has more turns than the first read takes (24): older ones come by scrolling up.
const long = await conversation(folders.notes, 'LONG', 60, 1), live = await conversation(folders.notes, 'LIVE', 16, 2);
const other = await conversation(folders.other, 'OTHER', 3, 3);
await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([
  { id: 'notes', name: '笔记', kind: 'local', cwd: folders.notes },
  { id: 'other', name: '别处', kind: 'local', cwd: folders.other },
  { id: 'ag', name: '另一个 CLI', kind: 'local', cwd: folders.ag, agent: 'agy' },
]));
// Never launch an installed CLI to list models or prompt a login in a reading-position test.
const bin = path.join(home, '.local', 'bin');
await installCliStubs(bin);
const path_ = [bin, process.env.PATH].join(path.delimiter);
const env = { ...privateServer.env, HOME: home, PATH: path_, LECTERN_LOCALE: 'zh-CN', CLAUDE_CONFIG_DIR: claudeDir, LECTERN_USER_DATA: profile,
  LECTERN_LOG_DIR: path.join(output, 'diagnostics'), LECTERN_DIAGNOSTIC_CONTENT: '0' };
delete env.ELECTRON_RUN_AS_NODE; delete env.LECTERN_DEV_URL;

let app, page;
const pane = view => page.locator(`.desk-pane[data-view="${view}"]`);
const row = chat => page.locator(`.session-row[data-session-id="${chat.sessionId}"]`);
const tab = (chat, view = 'primary') => page.locator(`.window-tabs .chat-tab[data-pane="${view}"]`).getByRole('tab', { name: `${chat.name} 问题 0`, exact: true });
const shows = (chat, i, view = 'primary') => pane(view).locator('article.message-assistant', { hasText: `${chat.name} 回复 ${i}：` }).first().waitFor();
const latestButton = view => pane(view).getByRole('button', { name: '滚动到最新消息', exact: true });
/** The first message in view: which one (its prompt or reply and turn) and how far below the top of the view it starts. */
const reading = view => page.evaluate(view => {
  const viewport = document.querySelector(`.desk-pane[data-view="${view}"] .conversation-scroll`);
  if (!viewport) return null;
  const top = viewport.getBoundingClientRect().top;
  const message = [...viewport.querySelectorAll('.message')].find(element => element.getBoundingClientRect().bottom > top);
  return { message: message?.textContent?.match(/[A-Z]+ (?:问题|回复) \d+/)?.[0] ?? null, offset: Math.round(message ? message.getBoundingClientRect().top - top : 0),
    below: Math.round(viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight) };
}, view);
const turnOf = place => Number(place?.message?.match(/\d+$/)?.[0]);
/** Reading `view` once it has not moved for a few frames (and is `want` when given, within a pixel). */
async function settled(view, want, why) {
  let last, same = 0, now;
  for (const until = Date.now() + 15000; Date.now() < until; await page.waitForTimeout(80)) {
    now = await reading(view);
    const fits = !want || now?.message === want.message && Math.abs(now.offset - want.offset) <= 1;
    same = JSON.stringify(now) === JSON.stringify(last) ? same + 1 : 0;
    last = now;
    if (fits && same >= 3) return now;
  }
  if (want) assert.deepEqual({ message: now?.message, offset: now?.offset }, { message: want.message, offset: want.offset }, why);
  return now;
}
async function atLatest(view, why) {
  const place = await settled(view);
  assert.ok(place.below <= 2, `${why}: at the latest message (${place.below}px below)`);
  assert.equal(await latestButton(view).count(), 0, `${why}: following the latest message`);
}
/** Scrolls `view` up with the wheel (the reader's own scrolling) by about `by` pixels. */
async function wheelUp(view, by) {
  const box = await pane(view).locator('.conversation-scroll').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
  for (let left = by; left > 0; left -= 400) { await page.mouse.wheel(0, -Math.min(400, left)); await page.waitForTimeout(40); }
}
async function show(chat, view = 'primary') {
  await tab(chat, view).click();
  await pane(view).locator('article.message', { hasText: `${chat.name} ` }).first().waitFor();
}
/** Marks the elements of the messages shown in `view`; afterwards, how many of those shown then carry the mark. */
const markMessages = view => page.evaluate(view => {
  for (const element of document.querySelectorAll(`.desk-pane[data-view="${view}"] .conversation-scroll .message`)) element.lecternMark = true;
}, view);
const marked = view => page.evaluate(view => {
  const all = [...document.querySelectorAll(`.desk-pane[data-view="${view}"] .conversation-scroll .message`)];
  return { all: all.length, marked: all.filter(element => element.lecternMark).length };
}, view);
/** Counts the frames in which `view` shows no message, until `stop`. */
const watchFrames = view => page.evaluate(view => {
  const frames = window.lecternFrames = { total: 0, empty: 0, stop: false };
  const tick = () => {
    if (frames.stop) return;
    frames.total++;
    if (!document.querySelector(`.desk-pane[data-view="${view}"] .conversation-scroll .message`)) frames.empty++;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}, view);
const framesSeen = () => page.evaluate(() => { window.lecternFrames.stop = true; return window.lecternFrames; });

const results = {};
try {
  app = await _electron.launch({ executablePath: process.argv[2], args: process.argv[2] ? [] : ['.'], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await resizeWindow(app, page, 1440, 900);
  // The second folder starts folded.
  await page.locator('.workspace-row[data-workspace-id="other"] .workspace-toggle[aria-expanded="false"]').click();
  for (const chat of [long, other, live]) { await openKept(page, row(chat)); await tab(chat).waitFor(); }
  // The reading checks first; the marks below run (and take their screenshots) even when one of them failed.
  let readingError;
  try {
    await show(long);
    await shows(long, 59);
    await atLatest('primary', 'LONG opens');
    // The oldest turn of the first read: older ones come by scrolling up.
    const firstRead = await pane('primary').locator('.conversation-scroll article.message').first().textContent().then(text => Number(text.match(/LONG (?:问题|回复) (\d+)/)[1]));
    assert.ok(firstRead > 10, `the first read leaves older turns (from ${firstRead})`);

    // Reading older messages of the loaded page: the same message at the same offset after another tab showed.
    await wheelUp('primary', 1500);
    const middle = await settled('primary');
    assert.ok(middle.below > 200 && turnOf(middle) >= firstRead, `scrolled up within the first page: ${JSON.stringify(middle)}`);
    await markMessages('primary');
    await show(other);
    await watchFrames('primary');
    await show(long);
    await settled('primary', middle, 'back on its tab: where it was left');
    const frames = await framesSeen(), kept = await marked('primary');
    assert.equal(frames.empty, 0, `no frame without the conversation: ${JSON.stringify(frames)}`);
    assert.ok(kept.all > 20 && kept.marked === kept.all, `its kept transcript, not a new one: ${JSON.stringify(kept)}`);
    results.seamless = { frames, kept };
    await latestButton('primary').waitFor();
    await page.keyboard.press('Control+Tab');
    await shows(other, 0);
    await row(long).click();
    await settled('primary', middle, 'Ctrl+Tab away, the sidebar back');
    results.sameMessage = middle;

    // Left at its latest message: back at the latest message, with the reply that came meanwhile.
    await show(live);
    await shows(live, 15);
    await atLatest('primary', 'LIVE');
    await show(long);
    await settled('primary', middle, 'LONG again');
    await live.more(16);
    await show(live);
    await shows(live, 16);
    await atLatest('primary', 'LIVE with a new reply');
    results.latest = true;

    // Inside older history, loaded by scrolling up.
    await show(long);
    await settled('primary', middle);
    for (let i = 0; i < 40 && !await pane('primary').locator('.conversation-scroll').getByText('LONG 问题 0', { exact: true }).count(); i++) await wheelUp('primary', 2000);
    await shows(long, 0);
    // A stale paging ticket or a jump to an already loaded turn does no
    // work. Stream subscribers should not pay for a second full IPC reply.
    const settledHistory = await page.evaluate(async id => {
      const current = await window.desktop.readWatchedSnapshot('notes', id, 'primary');
      const pageReply = await window.desktop.loadEarlierMessages('notes', id, 'expired', 3, 'events');
      const turnReply = await window.desktop.loadThroughTurn('notes', id, current.messages[0].id, 3, 'events');
      return { count: current.messages.length, compact: pageReply === undefined && turnReply === undefined };
    }, long.sessionId);
    assert.deepEqual(settledHistory, { count: 120, compact: true });
    for (let i = 0; i < 40 && !(turnOf(await reading('primary')) < firstRead - 6); i++) await wheelUp('primary', 600);
    await page.mouse.wheel(0, 137);
    const older = await settled('primary');
    assert.ok(turnOf(older) < firstRead && turnOf(older) > 2, `inside the older page: ${JSON.stringify(older)}`);
    await show(other);
    await show(long);
    await settled('primary', older, 'older history: the same place');
    results.olderLoaded = older;

    // The older pages are dropped while the tab is in the background (its folder is saved: a fresh read): read again.
    await show(other);
    await page.evaluate(async () => {
      const folder = (await window.desktop.listWorkspaces()).find(item => item.id === 'notes');
      await window.desktop.saveWorkspace(folder);
    });
    await page.evaluate(id => {
      window.__longReads = [];
      window.desktop.onSnapshot(snapshot => { if (snapshot.sessionId === id) window.__longReads.push(snapshot.messages.length); });
    }, long.sessionId);
    await show(long);
    // Its kept transcript shows at once, where it was left, so the place is checked only once the fresh read is in: it
    // comes later (the folder is located and read again first: 0.6 s on a busy macOS runner), drops the older pages and
    // reads them again. Checked before it, the place was the kept transcript's and no snapshot had come yet.
    await page.waitForFunction(() => window.__longReads.some(count => count < 120), null, { timeout: 15000 }).catch(() => {});
    await settled('primary', older, 'older history read again: the same place');
    const reads = await page.evaluate(() => window.__longReads);
    assert.ok(reads.length && Math.min(...reads) < 120, `a fresh read (messages per snapshot: ${reads})`);
    results.olderReadAgain = reads;

    // A jump can cover the entire archive in one frame. An offscreen group
    // must be drawn on arrival, not two frames after the first scroll event.
    await show(other);
    await show(long);
    await settled('primary', older, 'parked after reading the older page again');
    const jump = await page.evaluate(async () => {
      const view = document.querySelector('.conversation-scroll');
      const blocks = [...view.querySelectorAll('.transcript-group')].filter(g => g.style.contentVisibility === 'auto');
      const target = blocks.at(-1);
      if (!target) return { groups: 0 };
      const offset = () => target.getBoundingClientRect().top - view.getBoundingClientRect().top;
      const deltaY = offset() - 24;
      view.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY }));
      view.scrollTop += deltaY;
      await new Promise(requestAnimationFrame);
      return { groups: blocks.length, offset: offset(), ready: !target.style.contentVisibility,
        text: target.querySelector('.message').innerText.includes('LONG') };
    });
    assert.ok(jump.groups >= 2 && jump.ready && jump.text && Math.abs(jump.offset - 24) <= 1, JSON.stringify(jump));

    // Wrapping can change even at a fixed window width.
    const previousSpacing = await page.evaluate(() => {
      const style = document.documentElement.style, old = style.getPropertyValue('--chat-line-height');
      style.setProperty('--chat-line-height', '1.97');
      return old;
    });
    try {
      await page.waitForFunction(() => [...document.querySelectorAll('.transcript-group')].every(g => !g.style.contentVisibility));
      await shows(long, 0);
    } finally {
      await page.evaluate(old => document.documentElement.style.setProperty('--chat-line-height', old), previousSpacing);
    }
    results.jump = jump;

    // A closed tab forgets: opened again, it shows its latest message.
    await show(other);
    await page.evaluate(() => {
      window.__retained = [];
      window.__offRetention = window.desktop.onSnapshotWire(packet => {
        if ('_keepSnapshots' in packet) window.__retained.push(packet._keepSnapshots);
      });
    });
    await tab(long).click({ button: 'middle' });
    await tab(long).waitFor({ state: 'detached' });
    await page.waitForFunction(id => window.__retained.some(keys => !keys.some(key => key.endsWith('\0' + id))), long.sessionId);
    await page.evaluate(() => window.__offRetention());
    await row(long).click();
    await shows(long, 59);
    await atLatest('primary', 'a closed tab opened again');
    results.closedForgets = true;

    // Moved to a standalone window: the same message at the same offset there.
    await wheelUp('primary', 900);
    const moved = await settled('primary');
    assert.ok(moved.below > 200, JSON.stringify(moved));
    const detachedPromise = app.waitForEvent('window');
    await tab(long).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '移到新窗口' }).click();
    const detachedWin = await detachedPromise;
    await detachedWin.waitForLoadState('domcontentloaded');
    await detachedWin.locator('.desk-pane[data-view="primary"] .message').first().waitFor({ timeout: 15000 });
    await detachedWin.waitForFunction(text => {
      const viewport = document.querySelector('.desk-pane[data-view="primary"] .conversation-scroll');
      if (!viewport) return false;
      const box = viewport.getBoundingClientRect();
      const message = [...viewport.querySelectorAll('.message')].find(element => element.textContent?.includes(text));
      const rect = message?.getBoundingClientRect();
      return !!rect && rect.bottom > box.top - 150 && rect.top < box.top + box.height / 2;
    }, moved.message, { timeout: 15000 });

    // Merge back into an existing window with an open file panel. Seed a
    // different anchor so a stale position in either window cannot pass.
    const anchor = 'LONG 问题 54';
    const id = await detachedWin.locator('article.message-user', { hasText: anchor }).first().getAttribute('data-message-id');
    assert.ok(id);
    const file = { key: 'file:notes:notes.md', kind: 'file', title: 'notes.md', path: 'notes.md' };
    assert.equal(await detachedWin.evaluate(payload => window.desktop.moveTabToWindow('main', payload), {
      tab: { workspaceId: 'notes', sessionId: long.sessionId, title: 'LONG 问题 0' },
      sidePanel: { open: true, groups: [{ tabs: [file], shown: file.key }] },
      readingPosition: { message: id, offset: -8, after: 0 },
    }), true);
    await tab(long).waitFor();
    await page.locator('aside.side-panel .side-tabs .chat-tab-title', { hasText: 'notes.md' }).waitFor();
    await page.locator('aside.side-panel').getByText('Reading position fixture', { exact: true }).first().waitFor();
    await settled('primary', { message: anchor, offset: -8 }, 'merged tab still reads the transferred message');
    await detachedWin.close();
    results.moved = moved;
  } catch (error) {
    readingError = error;
    console.error('reading check failed:', error);
    await page.screenshot({ path: path.join(output, 'failure-reading.png') }).catch(() => {});
  }

  // Agent marks: one on every tab, first, whichever CLIs are open; the status dot after the title.
  const tabCount = await page.locator('.window-tabs .chat-tab').count();
  assert.equal(await page.locator('.window-tabs .chat-tab-main > .chat-tab-agent:first-child[data-agent="claude"]').count(), tabCount, 'one CLI: its mark first on every tab');
  assert.equal(await page.locator('.window-tabs .chat-tab-main > .chat-tab-title ~ .session-status-dot').count(), await page.locator('.window-tabs .chat-tab .session-status-dot').count(),
    'the status dot after the title');
  await showAgentView(page, 'Antigravity');
  await page.locator('.new-chat-button').click();
  await page.locator('.window-tabs .chat-tab-title', { hasText: '新对话 · 另一个 CLI' }).waitFor();
  const marks = await page.evaluate(() => [...document.querySelectorAll('.window-tabs .chat-tab')].map(tab => {
    const mark = tab.querySelector('.chat-tab-agent');
    return { title: tab.querySelector('.chat-tab-title')?.textContent, name: mark?.getAttribute('data-tip'), alt: mark?.getAttribute('alt'), tip: mark?.getAttribute('data-tip'),
      width: mark?.getBoundingClientRect().width, drawn: mark?.complete && mark.naturalWidth > 0, first: !!mark && mark === mark.parentElement?.firstElementChild
        && mark.parentElement.matches('.chat-tab-main'), before: !!mark?.nextElementSibling?.matches('.chat-tab-title') };
  }));
  const expected = marks.map(mark => ({ ...mark, name: mark.title.startsWith('新对话') ? 'Antigravity CLI' : 'Claude Code' }));
  assert.deepEqual(marks, expected.map(mark => ({ ...mark, alt: '', tip: mark.name, width: 14, drawn: true, first: true, before: true })), JSON.stringify(marks));
  assert.ok(marks.length >= 4, JSON.stringify(marks));
  // What shows or is read out (text, names, hover cards): never "agy" (data-agent is not shown).
  const words = await page.locator('.window-tabs').evaluateAll(strips => strips.map(strip => [strip.innerText,
    ...[...strip.querySelectorAll('[alt], [title], [aria-label], [data-tip]')].flatMap(element =>
      ['alt', 'title', 'aria-label', 'data-tip'].map(name => element.getAttribute(name) ?? ''))].join(' ')).join(' '));
  assert.doesNotMatch(words, /\bagy\b/i, 'no "agy" in the tabs');
  await page.locator('.window-tabs .chat-tab-agent[data-agent="agy"]').hover();
  await page.locator('.hover-tip', { hasText: 'Antigravity CLI' }).first().waitFor();
  await page.screenshot({ path: path.join(output, 'agent-marks.png') });
  await page.locator('.window-tabs').screenshot({ path: path.join(output, 'agent-marks-strip.png') });
  // The same marks on the dark theme (the app follows the system's by default).
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(400);
  await page.locator('.window-tabs').screenshot({ path: path.join(output, 'agent-marks-strip-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.locator('.window-tabs .chat-tab', { hasText: '新对话 · 另一个 CLI' }).locator('.chat-tab-close').click({ force: true });
  await page.locator('.window-tabs .chat-tab-title', { hasText: '新对话 · 另一个 CLI' }).waitFor({ state: 'detached' });
  await page.waitForFunction(() => !document.querySelector('.window-tabs .chat-tab-agent[data-agent="agy"]') && document.querySelectorAll('.window-tabs .chat-tab-agent').length === document.querySelectorAll('.window-tabs .chat-tab').length);
  results.agentMarks = marks.length;
  if (readingError) throw readingError;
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
