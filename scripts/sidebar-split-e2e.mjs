// Upgrade a profile saved before in-window splits became separate windows.
// The primary conversation must remain selected. Old secondary tabs, including
// one from another folder, must survive exactly once and reopen after reload.
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';

const output = path.resolve('test-results', 'sidebar-split');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

const key = 'lectern.desktop.preferences.v1';
const root = await realpath(await mkdtemp(path.join(tmpdir(), 'lectern-upgrade-')));
const privateServer = createPrivateTmux(root);
const profile = path.join(root, 'profile'), claudeDir = path.join(root, 'config');
const env = { ...privateServer.env, LECTERN_LOCALE: 'zh-CN', CLAUDE_CONFIG_DIR: claudeDir,
  LECTERN_USER_DATA: profile, LECTERN_LOG_DIR: path.join(root, 'logs') };
delete env.ELECTRON_RUN_AS_NODE;
delete env.LECTERN_DEV_URL;

/** One history file per title, the first the oldest (from 1 January, or `day`); returns their session ids. */
async function history(claudeDir, cwd, titles, reply, day = 1) {
  const project = path.join(claudeDir, 'projects', cwd.replace(/[^a-z0-9-]/gi, '-'));
  await mkdir(project, { recursive: true }); await mkdir(cwd, { recursive: true });
  return Promise.all(titles.map(async (title, index) => {
    const sessionId = randomUUID(), timestamp = new Date(Date.UTC(2026, 0, day, 0, index)).toISOString();
    const rows = [
      { type: 'user', uuid: randomUUID(), sessionId, cwd, timestamp, message: { role: 'user', content: title } },
      { type: 'assistant', uuid: randomUUID(), sessionId, cwd, timestamp, message: { id: randomUUID(), role: 'assistant', content: [{ type: 'text', text: reply(title) }], stop_reason: 'end_turn' } },
    ];
    await writeFile(path.join(project, `${sessionId}.jsonl`), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    return sessionId;
  }));
}

let app, page;
try {
  const response = title => '历史回复 ' + title;
  const folders = ['designs', 'notes'].map(id => ({ id, name: id, kind: 'local', cwd: path.join(root, id) }));
  const chats = Array.from({ length: 9 }, (_, n) => '设计 ' + (n + 1));
  const ids = await history(claudeDir, folders[0].cwd, chats, response);
  const [other] = await history(claudeDir, folders[1].cwd, ['笔记'], response, 2);
  const primary = { workspaceId: 'designs', sessionId: ids[0], title: chats[0] };
  const recent = { workspaceId: 'designs', sessionId: ids.at(-1), title: chats.at(-1) };
  const secondary = { workspaceId: 'notes', sessionId: other, title: '笔记' };
  await mkdir(profile, { recursive: true });
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify(folders));
  app = await _electron.launch({ executablePath: process.argv[2], args: process.argv[2] ? [] : ['.'], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  await resizeWindow(app, page, 1440, 900);
  await page.locator('.workspace-row[data-workspace-id="designs"]').waitFor();
  // Seed once before the app reads preferences. A second reload must use its own migrated layout.
  await page.addInitScript(({ key, primary, secondary, recent }) => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', 'yes');
    const prefs = JSON.parse(localStorage.getItem(key) ?? '{}');
    localStorage.setItem(key, JSON.stringify({ ...prefs, split: true, active: 'secondary',
      panes: { primary, secondary }, tabs: { primary: [primary, recent], secondary: [secondary, primary] },
    }));
  }, { key, primary, secondary, recent });
  const focus = async chat => {
    await page.getByText(response(chat.title), { exact: true }).waitFor();
    const tab = page.locator('.window-tabs .chat-tab[data-shown] .chat-tab-title');
    assert.equal(await tab.innerText(), chat.title);
    await page.locator(`.session-row[data-session-id="${chat.sessionId}"][aria-current="page"]`).waitFor();
    assert.equal(await page.locator('[data-split-open], .desk-pane[data-view="secondary"]').count(), 0);
    assert.deepEqual(await page.locator('.window-tabs .chat-tab-title').allTextContents(),
      [primary.title, recent.title, secondary.title]);
  };
  const select = async chat => {
    await page.locator('.window-tabs .chat-tab-main').filter({ hasText: chat.title }).click();
    await focus(chat);
  };
  await page.reload();
  await focus(primary);
  await select(secondary);
  await select(recent);
  await select(primary);
  await page.waitForFunction(({ key, id }) => {
    const prefs = JSON.parse(localStorage.getItem(key) || '{}');
    return !prefs.split && prefs.panes?.primary?.sessionId === id && prefs.tabs?.primary?.length === 3;
  }, { key, id: primary.sessionId });
  await page.reload();
  await focus(primary);
  await select(secondary);
  console.log('PASS legacy split migration, tab order, deduplication, active history and reload');
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  privateServer.killAll();
  await rm(root, { recursive: true, force: true });
}
