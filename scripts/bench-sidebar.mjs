// npm run bundle && npm run bench:sidebar. Exercise real Electron storage
// events and folder badges. The sibling window and discovery results are synthetic.
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from './fixtures/electron.mjs';
import { refreshFolderUntil } from './fixtures/sidebar-refresh.mjs';
import { offlineEnv } from './fixtures/offline-env.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';

const folders = 8, count = 2500, loops = 30;
const root = await realpath(await mkdtemp(path.join(tmpdir(), 'lt-sidebar-')));
const started = performance.now();
const log = (phase, data) => console.log(JSON.stringify({ phase, elapsedMs: Math.round(performance.now() - started), ...data }));
let tmux, app;
try {
  tmux = createPrivateTmux(path.join(root, 'tmux'), { env: offlineEnv(process.env, root) });
  const env = { ...tmux.env, TMPDIR: root, LECTERN_USER_DATA: path.join(root, 'profile'),
    LECTERN_NODE_BINARY: process.execPath, LECTERN_LOG_DIR: path.join(root, 'logs'), LECTERN_DIAGNOSTIC_CONTENT: '0' };
  app = await _electron.launch({ args: ['.'], env });
  const page = await app.firstWindow(), errors = [];
  page.setDefaultTimeout(40000);
  page.on('pageerror', e => errors.push(e.message));
  await page.locator('.sidebar-tree').waitFor();
  log('ready', { folders, count, loops });
  const keys = await app.evaluate(({ BrowserWindow, ipcMain }, { root, folders, count }) => {
    const list = Array.from({ length: folders }, (_, i) => ({
      id: 'bench-' + i, name: 'Project ' + i, kind: 'local', cwd: root + '/project-' + i,
    }));
    const sessions = Array.from({ length: count }, (_, i) => ({
      id: 's' + i, title: 'Chat ' + i, updatedAt: new Date(1680000000000 + i * 1000).toISOString(),
      path: root + '/history/' + i, mapping: 'unbound', status: 'history',
      replyProgress: { inode: String(i + 1), offset: 811 },
    }));
    ipcMain.removeHandler('lectern:listWorkspaces');
    ipcMain.handle('lectern:listWorkspaces', () => list);
    ipcMain.removeHandler('lectern:discover');
    ipcMain.handle('lectern:discover', (_, id) => {
      const status = id === list[0].id && globalThis.benchStatus;
      const rows = status ? [{ ...sessions[0], paneId: '%14', status }, ...sessions.slice(1)] : sessions;
      return { workspace: list.find(w => w.id === id), sessions: rows, panes: [] };
    });
    BrowserWindow.getAllWindows().forEach(w => w.webContents.send('lectern:workspaces-changed'));
    return list.map(w => 'lectern.sidebar-receipts.v2:' + JSON.stringify([w.id, w.kind, null, null, w.cwd, null]));
  }, { root, folders, count });
  await page.waitForFunction(keys => keys.every(key => localStorage.getItem(key)), keys);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
  const row = page.locator('.workspace-row[data-workspace-id="bench-0"]');
  const list = page.locator('#workspace-children-bench-0 .session-title');
  const toggle = async open => {
    const button = row.locator('.workspace-select');
    if (await button.getAttribute('aria-expanded') !== String(open)) await button.evaluate(b => b.click());
    if (open) {
      await list.first().waitFor();
      assert.deepEqual(await list.allTextContents(), Array.from({ length: 5 }, (_, i) => 'Chat ' + (count - 1 - i)));
    } else await list.first().waitFor({ state: 'detached' });
  };
  for (const open of [false, true]) {
    await toggle(open);
    const before = await metrics();
    const result = await page.evaluate(async ({ key, loops }) => {
      const previous = localStorage.getItem(key), rows = JSON.parse(previous);
      const next = JSON.stringify(rows.map(entry => entry[0] === 's0' ? [...entry, true] : entry));
      const times = [];
      const folder = document.querySelector('.workspace-row[data-workspace-id="bench-0"]');
      for (let i = 0; i < loops; i++) {
        const start = performance.now(), newValue = i % 2 ? previous : next;
        const oldValue = localStorage.getItem(key);
        localStorage.setItem(key, newValue);
        window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue, storageArea: localStorage }));
        do {
          await new Promise(requestAnimationFrame);
          if (performance.now() - start > 5000) throw new Error('Wrong folder dot at ' + i);
        } while ((folder.dataset.status === 'unread') !== (i % 2 === 0));
        times.push(performance.now() - start);
      }
      times.sort((a, b) => a - b);
      return { p50Ms: +times[Math.floor(loops / 2)].toFixed(1), p95Ms: +times[Math.floor(loops * .95)].toFixed(1) };
    }, { key: keys[0], loops });
    const after = await metrics();
    log(open ? 'expanded' : 'collapsed', { ...result,
      taskMs: Math.round((after.TaskDuration - before.TaskDuration) * 1000),
      scriptMs: Math.round((after.ScriptDuration - before.ScriptDuration) * 1000) });
  }
  // Now change the data itself. The live session sits behind the first
  // 2,499 rows. A context-menu refresh should change the closed folder's dot.
  await toggle(false);
  const before = await metrics(), changes = 10;
  for (let i = 0; i < changes; i++) {
    const status = i % 2 ? 'error' : 'waiting';
    await app.evaluate((_, status) => { globalThis.benchStatus = status; }, status);
    await refreshFolderUntil(page, 'bench-0', row.locator('.session-status-dot.state-' + status));
  }
  const after = await metrics();
  log('refresh', { changes, taskMs: Math.round((after.TaskDuration - before.TaskDuration) * 1000),
    scriptMs: Math.round((after.ScriptDuration - before.ScriptDuration) * 1000) });
  assert.deepEqual(errors, []);
} finally {
  try { await app?.close(); }
  finally {
    try { tmux?.killAll(); }
    finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  }
}
