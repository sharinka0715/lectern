// node scripts/cc-matrix/probe-ssh-drop.mjs [--version 2.1.337] [--output dir] [--freeze 40] [--watch 90] [--chats 2] [--keep-connections]
// What the sidebar shows when the SSH connection drops and comes back. The desktop app (built:
// npm run build) works on two SSH folders of a disposable loopback sshd whose sessions are the
// matrix sandbox (fresh Claude config, loopback fake API, private tmux). It opens --chats running
// chats in each folder, keeps the first one on screen, then cuts the network: sshd and every
// session it serves are stopped (SIGSTOP: nothing answers, as on a dropped link) for --freeze
// seconds; then those sessions are killed and the daemon resumes (the link is back, the old TCP
// connections are gone), or with --keep-connections everything resumes (a blip the connections
// survive). Each second until --watch seconds later it records every chat row's
// state (data-status, label, detail) and each folder's note, to report.json in --output.
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchApp, ui } from './app.mjs';
import { ensureVersion } from './install.mjs';
import { startFakeApi } from './fake-api.mjs';
import { createSandbox, descendants } from './sandbox.mjs';
import { startLoopback } from '../fixtures/loopback-ssh.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const version = option('--version', '2.1.337');
const output = path.resolve(option('--output', path.join('test-results', 'ssh-drop-probe')));
const freezeSeconds = Number(option('--freeze', '40')), watchSeconds = Number(option('--watch', '90'));
const chats = Number(option('--chats', '2')), keepConnections = args.includes('--keep-connections');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const started = Date.now();
const log = line => console.log(`[${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s] ${line}`);
const host = 'ccm-loopback';

/** sshd and every process it serves (the connections, their shells): the "network" to cut. */
const served = daemonPid => descendants(daemonPid).map(item => item.pid);
const signal = (pids, name) => { for (const pid of pids) { try { process.kill(pid, name); } catch {} } };
const daemonPid = configFile => {
  const line = execFileSync('ps', ['-A', '-o', 'pid=,command=']).toString().split('\n')
    .find(row => row.includes('/usr/sbin/sshd') && row.includes(configFile));
  return Number(line?.trim().split(/\s+/)[0]);
};

/** Every chat row and folder note in the sidebar. */
const sidebar = page => page.evaluate(() => ({
  rows: [...document.querySelectorAll('.session-row[data-session-id]')].map(row => ({
    folder: row.dataset.workspaceId, id: row.dataset.sessionId.slice(0, 8), status: row.dataset.status,
    live: row.dataset.sessionLive, loading: row.dataset.loading === 'true',
    label: row.querySelector('.session-state-label')?.textContent ?? '', detail: (row.getAttribute('title') ?? '').split(row.dataset.sessionId)[1]?.trim() ?? '',
    active: row.classList.contains('active') })),
  notes: [...document.querySelectorAll('.tree-note-error')].map(note => note.textContent),
  machine: [...document.querySelectorAll('.machine-connection')].map(item => item.textContent),
}));

await mkdir(output, { recursive: true });
const binary = await ensureVersion(version, { log });
const api = await startFakeApi({ logFile: path.join(output, 'fake-api.jsonl') });
const sandbox = await createSandbox({ version, binary, api });
const report = { version, freezeSeconds, watchSeconds, timeline: [], events: [] };
const event = text => { log(text); report.events.push({ at: Date.now() - started, text }); };
let app, loopback, frozen = [];
try {
  // Two trusted folders on the "remote" machine (the sandbox).
  const folders = ['alpha', 'beta'].map(name => ({ id: `ccm-ssh-${name}`, name: `ccm-ssh-${name}`, cwd: path.join(sandbox.root, name) }));
  const configFile = path.join(sandbox.config, '.claude.json'), config = JSON.parse(await readFile(configFile, 'utf8'));
  for (const folder of folders) {
    await mkdir(folder.cwd, { recursive: true });
    config.projects[folder.cwd] = { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true };
  }
  await writeFile(configFile, JSON.stringify(config, null, 2));
  // The remote side: sshd's sessions get the sandbox's environment (HOME, config, TMUX_TMPDIR, API).
  const sshRoot = path.join(sandbox.root, 'sshd');
  await mkdir(sshRoot, { mode: 0o700 });
  loopback = await startLoopback({ root: sshRoot, env: sandbox.env, alias: host });
  // Its sessions must reach the private tmux server, never the default one.
  const remoteTmux = execFileSync('/usr/bin/ssh', ['-F', loopback.configPath, '-o', 'BatchMode=yes', host, 'printf %s "$TMUX_TMPDIR|$TMUX|$HOME"']).toString();
  if (remoteTmux !== `${sandbox.env.TMUX_TMPDIR}||${sandbox.home}`) throw new Error(`remote environment is not the sandbox's: ${remoteTmux}`);
  const sshd = daemonPid(path.join(sshRoot, 'sshd_config'));
  if (!(sshd > 1)) throw new Error('loopback sshd not found');
  // The app's ssh reaches it through the fixture's client config.
  const sshBin = path.join(sandbox.root, 'ssh-bin');
  await mkdir(sshBin);
  await writeFile(path.join(sshBin, 'ssh'), `#!/bin/sh\ncase "$1" in -F|-V) exec /usr/bin/ssh "$@";; esac\nexec /usr/bin/ssh -F ${JSON.stringify(loopback.configPath)} "$@"\n`, { mode: 0o700 });
  await writeFile(path.join(sandbox.profile, 'workspaces.json'), JSON.stringify(folders.map(folder => ({ ...folder, kind: 'ssh', host })), null, 2));
  sandbox.env.LECTERN_TEST_SSH_CONTROL_ROOT = sshRoot;
  const appEnv = { ...sandbox.env, PATH: `${sshBin}:${sandbox.env.PATH}` };
  ({ app } = await launchApp({ ...sandbox, env: appEnv }, { output }));
  const page = await app.firstWindow(), driver = ui(page, sandbox);
  event('app started');
  // Running chats in each folder; the first stays on screen, the rest read in the background.
  const ids = [];
  for (const folder of folders) for (let n = 1; n <= chats; n++) {
    await driver.openDraft(folder.name);
    await driver.send(`hello ${folder.name} ${n}`);
    await driver.waitReply('OK.', { timeout: 120_000 });
    ids.push(await driver.activeSessionId());
    event(`chat ${folder.name} ${n}: ${ids.at(-1)}`);
  }
  await page.locator(`.session-row[data-session-id="${ids[0]}"]`).click();
  await driver.ready();
  // Wait until every row shows a confirmed state, as before any drop.
  const settled = state => state.rows.length >= ids.length && state.rows.every(row => row.status !== 'unknown' && !row.loading);
  for (const end = Date.now() + 60_000; Date.now() < end && !settled(await sidebar(page));) await delay(500);
  const sample = async phase => report.timeline.push({ at: Date.now() - started, phase, ...await sidebar(page) });
  for (let i = 0; i < 5; i++) { await sample('before'); await delay(1000); }
  // The link drops: nothing the daemon serves answers any more.
  frozen = served(sshd);
  signal(frozen, 'SIGSTOP');
  event(`network down: ${frozen.length} sshd processes stopped`);
  for (let i = 0; i < freezeSeconds; i++) { await sample('down'); await delay(1000); }
  // The link is back; the old connections are gone (or, with --keep-connections, a short blip they survive).
  const old = frozen.filter(pid => pid !== sshd);
  if (keepConnections) signal(frozen, 'SIGCONT');
  else { signal(old, 'SIGKILL'); signal([sshd], 'SIGCONT'); }
  frozen = [];
  event(`network up: ${old.length} old sshd sessions ${keepConnections ? 'resumed' : 'killed'}, daemon resumed`);
  for (let i = 0; i < watchSeconds; i++) { await sample('up'); await delay(1000); }
  // Per row: each change of state, and the rows still unconfirmed at the end.
  const changes = {};
  for (const entry of report.timeline) for (const row of entry.rows) {
    const key = `${row.folder}/${row.id}`, value = `${row.status}|${row.label}|${row.loading ? 'loading' : ''}|${row.detail}`;
    const list = changes[key] ??= [];
    if (list.at(-1)?.value !== value) list.push({ at: entry.at, phase: entry.phase, value });
  }
  report.changes = changes;
  report.notes = [...new Set(report.timeline.filter(entry => entry.notes.length).map(entry => `${entry.phase}: ${entry.notes.join(' / ')}`))];
  const last = report.timeline.at(-1);
  report.unconfirmedAtEnd = last.rows.filter(row => row.status === 'unknown' || row.status === 'offline').map(row => `${row.folder}/${row.id} ${row.label} ${row.detail}`);
  for (const [key, list] of Object.entries(changes)) {
    console.log(key);
    for (const item of list) console.log(`  ${(item.at / 1000).toFixed(1).padStart(7)}s ${item.phase.padEnd(6)} ${item.value}`);
  }
  console.log('notes:', report.notes);
  console.log('unconfirmed at end:', report.unconfirmedAtEnd);
} catch (error) {
  report.error = String(error?.stack ?? error);
  console.error(error);
  process.exitCode = 1;
} finally {
  if (frozen.length) signal(frozen, 'SIGCONT');
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await app?.close().catch(() => {});
  loopback?.stop();
  const leftovers = await sandbox.close({ keep: args.includes('--keep') });
  if (leftovers.length) console.log('leftover processes:', leftovers);
  await api.close();
}
