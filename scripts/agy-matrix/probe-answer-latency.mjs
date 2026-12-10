// npm run build && node scripts/agy-matrix/probe-answer-latency.mjs [--delay 150] [--output dir] [--keep]
// How long answering an Antigravity CLI card takes over a slow SSH link, and how many remote commands it
// costs (a manual probe, not part of the test matrix). The desktop app works on an Antigravity folder of a
// disposable loopback sshd whose sessions run the real agy in the sandbox (isolated HOME, loopback fake
// gateway, private tmux); the app's ssh reaches it through a relay that holds every chunk --delay ms each
// way (a round trip costs 2 × delay more). Measured, from the click until the card is gone: a command's
// permission (its first choice: Enter), the third of four options of a question (two arrows and Enter),
// and a written-in answer (four arrows, Enter, the text, Enter). Each step's time and its remote commands
// (diagnostics: transport.command.request, by tag) go to report.json in --output.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from '../fixtures/electron.mjs';
import { createPrivateTmux } from '../fixtures/private-tmux.mjs';
import { startLoopback } from '../fixtures/loopback-ssh.mjs';
import { startGateway } from './fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from './sandbox.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const delayMs = Number(option('--delay', '150'));
const rounds = Number(option('--rounds', '2'));
const output = path.resolve(option('--output', path.join('test-results', 'agy-answer-latency-probe')));
const started = Date.now();
const log = line => console.log(`[${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s] ${line}`);
const host = 'agy-loopback';
const run = promisify(execFile);
const agy = findAgy();
if (!agy) { console.log('agy is not installed'); process.exit(1); }

/** A TCP relay to `port` that holds each chunk `delay` ms in either direction (order kept). Closing it drops its
 * connections too: the app's SSH master (it outlives the app) then ends, and this process can exit. */
async function slowRelay(port, delay) {
  const sockets = new Set();
  const server = createServer(client => {
    const upstream = createConnection({ host: '127.0.0.1', port });
    for (const socket of [client, upstream]) { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); }
    const pipe = (from, to) => {
      from.on('data', chunk => setTimeout(() => { if (!to.destroyed) to.write(chunk); }, delay));
      from.on('end', () => setTimeout(() => to.end(), delay));
      from.on('error', () => to.destroy());
    };
    pipe(client, upstream);
    pipe(upstream, client);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { port: server.address().port, close: () => { server.close(); for (const socket of sockets) socket.destroy(); } };
}

/** The remote commands the app ran between `from` and `to` (ms since the epoch), by tag. */
async function commands(directory, from, to) {
  const tags = {};
  for (const name of (await readdir(directory).catch(() => [])).filter(file => file.endsWith('.jsonl'))) {
    for (const line of (await readFile(path.join(directory, name), 'utf8')).split('\n')) {
      if (!line.includes('"transport.command.request"')) continue;
      const entry = JSON.parse(line), at = Date.parse(entry.timestamp);
      if (at < from || at > to) continue;
      const tag = entry.context?.commandTag ?? '?';
      tags[tag] = (tags[tag] ?? 0) + 1;
    }
  }
  return { total: Object.values(tags).reduce((sum, n) => sum + n, 0), tags };
}

const options = ['Alpha', 'Beta', 'Gamma', 'Delta'];
const plans = {
  ASKFOUR: [{ calls: [{ name: 'ask_question', args: { questions: [{ question: 'Which one?', options }] } }] }, { text: 'Done (askfour).' }],
  WRITEIN: [{ calls: [{ name: 'ask_question', args: { questions: [{ question: 'Which one?', options }] } }] }, { text: 'Done (writein).' }],
  RUNCMD: [{ text: 'Running.', calls: [{ name: 'run_command', args: { CommandLine: 'echo probe-ran', toolSummary: 'Probe command', WaitMsBeforeAsync: 5000 } }] }, { text: 'Done (runcmd).' }],
};
await mkdir(output, { recursive: true });
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-agy-latency-')));
const gateway = await startGateway({ plans });
const sandbox = agySandbox({ gatewayPort: gateway.port, root });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const folder = sandbox.folder('agy-ssh').path;
sandbox.trust([folder]);
const report = { delayMs, rounds, agy: (await run(agy, ['--version'], { env: { ...process.env, ...sandbox.env } }).catch(() => ({ stdout: '' }))).stdout.trim(), steps: [] };
let app, loopback, lagged, sshRoot;
try {
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(agy, path.join(sandbox.home, '.local', 'bin', 'agy'));
  // Short: the app's SSH control sockets go under it (a Unix socket path is limited to about 100 bytes).
  sshRoot = await mkdtemp('/tmp/lal-');
  // The sessions' own environment: the sandbox's and the private tmux (sshd gives them its default PATH).
  const remoteEnv = { ...sandbox.env, TMUX_TMPDIR: privateServer.env.TMUX_TMPDIR, LANG: 'C.UTF-8' };
  loopback = await startLoopback({ root: sshRoot, env: remoteEnv, alias: host });
  // The app's ssh goes through the slow relay (the fixture's own check went direct).
  const clientConfig = await readFile(loopback.configPath, 'utf8');
  lagged = await slowRelay(Number(/Port (\d+)/u.exec(clientConfig)[1]), delayMs);
  await writeFile(loopback.configPath, clientConfig.replace(/Port \d+/u, `Port ${lagged.port}`));
  const remote = (await run('/usr/bin/ssh', ['-F', loopback.configPath, '-o', 'BatchMode=yes', host, 'printf %s "$TMUX_TMPDIR|$TMUX|$HOME"'])).stdout;
  if (remote !== `${remoteEnv.TMUX_TMPDIR}||${sandbox.home}`) throw new Error(`remote environment is not the sandbox's: ${remote}`);
  const sshBin = path.join(root, 'ssh-bin');
  await mkdir(sshBin);
  await writeFile(path.join(sshBin, 'ssh'), `#!/bin/sh\ncase "$1" in -F|-V) exec /usr/bin/ssh "$@";; esac\nexec /usr/bin/ssh -F ${JSON.stringify(loopback.configPath)} "$@"\n`, { mode: 0o700 });
  const profile = path.join(root, 'profile');
  await mkdir(profile, { recursive: true });
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([{ id: 'agy-ssh', name: 'agy-ssh', kind: 'ssh', host, cwd: folder, agent: 'agy' }], null, 2));
  const diagnostics = path.join(output, 'diagnostics');
  await rm(diagnostics, { recursive: true, force: true });
  const env = { ...process.env, ...privateServer.env, PATH: `${sshBin}:${process.env.PATH}`, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile,
    LECTERN_LOG_DIR: diagnostics, LECTERN_LOG_MAX_FILES: '40', LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_TEST_SSH_CONTROL_ROOT: sshRoot };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ args: ['.', ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], env, timeout: 60_000 });
  const page = await app.firstWindow();
  page.setDefaultTimeout(60_000);
  await resizeWindow(app, page, 1400, 900).catch(() => {});
  await page.getByRole('tab', { name: 'Antigravity' }).click();
  const ready = () => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); }, null, { timeout: 120_000 });
  const send = async text => { await ready(); await page.locator('form.composer textarea').fill(text); await page.locator('form.composer .send-button').click(); };
  const waitReply = needle => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')].some(el => el.innerText.includes(text)), needle, { timeout: 120_000 });
  const card = page.locator('section.permission-card:not([data-leaving])');
  /** One click on the card, timed until the card is gone, with the remote commands meanwhile. */
  const step = async (name, act) => {
    await card.waitFor({ timeout: 120_000 });
    await page.waitForFunction(() => document.querySelector('section.permission-card:not([data-leaving])')?.getAttribute('aria-busy') !== 'true', null, { timeout: 60_000 }).catch(() => {});
    const from = Date.now();
    await act();
    await card.waitFor({ state: 'detached', timeout: 120_000 });
    const to = Date.now();
    await new Promise(resolve => setTimeout(resolve, 1500));
    const result = { name, ms: to - from, commands: await commands(diagnostics, from, to) };
    report.steps.push(result);
    log(`${name}: ${result.ms} ms, ${result.commands.total} remote commands ${JSON.stringify(result.commands.tags)}`);
  };
  await page.getByRole('button', { name: '在 agy-ssh 新建对话' }).click();
  await send('hello');
  await waitReply('REPLY to: hello');
  for (let round = 1; round <= rounds; round++) {
    await send(`RUNCMD round ${round}`);
    await step('command: its first choice', () => card.locator('[data-permission-option="1"]').click());
    await waitReply('Done (runcmd).');
    await send(`ASKFOUR round ${round}`);
    await step('question: third of four', () => card.locator('[data-permission-option="3"]').click());
    await waitReply('Done (askfour).');
    await send(`WRITEIN round ${round}`);
    await card.waitFor({ timeout: 120_000 });
    await card.locator('[data-permission-option="5"]').click();
    await card.locator('[data-permission-write-in] input').fill(`Herbal water ${round}`);
    await step('question: a written-in answer', () => card.locator('[data-permission-write-in] button[type="submit"]').click());
    await waitReply('Done (writein).');
  }
} catch (error) {
  report.error = String(error?.stack ?? error);
  console.error(error);
  const page = app && await app.firstWindow().catch(() => undefined);
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  console.error('UI', JSON.stringify(await page?.evaluate(() => ({ banners: [...document.querySelectorAll('.error-banner, .resume-bar, .notice-banner, [role="alert"]')]
    .map(el => el.textContent?.slice(0, 200)), status: document.querySelector('.session-row.active')?.getAttribute('data-status') })).catch(() => ({}))));
  try {
    const pane = privateServer.tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-agy-/.test(line))?.split(' ')[0];
    console.error('PANE\n' + (pane ? privateServer.tmux('capture-pane', '-p', '-t', pane) : '(none)').split('\n').filter(line => line.trim()).slice(-20).join('\n'));
  } catch (failure) { console.error('no pane', String(failure)); }
  process.exitCode = 1;
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await app?.close().catch(() => {});
  lagged?.close();
  loopback?.stop();
  // agy writes its caches as it quits: wait for it before the sandbox goes.
  await stopAgyServer(privateServer);
  await gateway.close();
  if (!args.includes('--keep')) for (const dir of [root, sshRoot]) if (dir) await rm(dir, { recursive: true, force: true });
}
