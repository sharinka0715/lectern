// node scripts/cc-matrix/probe-question-latency.mjs [--version 2.1.340] [--delay 150] [--output dir]
// How long answering an AskUserQuestion card takes over a slow SSH link, and how many remote
// commands it costs. The desktop app (built: npm run build) works on an SSH folder of a disposable
// loopback sshd whose sessions are the matrix sandbox (fresh Claude config, loopback fake API,
// private tmux); the app's ssh reaches it through a relay that holds every chunk --delay ms each
// way (a round trip costs 2 × delay more). Measured, from the click until the card shows the result:
// choosing the third of four options (two arrows and Enter: the card goes), focusing "Type
// something" (four arrows: its editor opens), writing an answer into it, and using it (the card goes).
// Each step's time and its remote commands (diagnostics: transport.command.request, by tag) go to
// report.json in --output.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import path from 'node:path';
import { launchApp, sel, ui } from './app.mjs';
import { ensureVersion } from './install.mjs';
import { startFakeApi } from './fake-api.mjs';
import { createSandbox } from './sandbox.mjs';
import { startLoopback } from '../fixtures/loopback-ssh.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const version = option('--version', '2.1.340');
const delayMs = Number(option('--delay', '150'));
const output = path.resolve(option('--output', path.join('test-results', 'question-latency-probe')));
const started = Date.now();
const log = line => console.log(`[${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s] ${line}`);
const host = 'ccm-loopback';
const run = promisify(execFile);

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

await mkdir(output, { recursive: true });
const binary = await ensureVersion(version, { log });
const api = await startFakeApi({ logFile: path.join(output, 'fake-api.jsonl') });
const sandbox = await createSandbox({ version, binary, api });
const report = { version, delayMs, steps: [] };
let app, loopback, lagged;
try {
  const folder = { id: 'ccm-ssh-main', name: 'ccm-ssh-main', cwd: path.join(sandbox.root, 'main') };
  const configFile = path.join(sandbox.config, '.claude.json'), config = JSON.parse(await readFile(configFile, 'utf8'));
  await mkdir(folder.cwd, { recursive: true });
  config.projects[folder.cwd] = { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true };
  await writeFile(configFile, JSON.stringify(config, null, 2));
  const sshRoot = path.join(sandbox.root, 'sshd');
  await mkdir(sshRoot, { mode: 0o700 });
  loopback = await startLoopback({ root: sshRoot, env: sandbox.env, alias: host });
  // The app's ssh goes through the slow relay (the fixture's own check above went direct).
  const clientConfig = await readFile(loopback.configPath, 'utf8');
  lagged = await slowRelay(Number(/Port (\d+)/u.exec(clientConfig)[1]), delayMs);
  await writeFile(loopback.configPath, clientConfig.replace(/Port \d+/u, `Port ${lagged.port}`));
  // (Not execFileSync: the relay runs on this process's event loop.)
  const remote = (await run('/usr/bin/ssh', ['-F', loopback.configPath, '-o', 'BatchMode=yes', host, 'printf %s "$TMUX_TMPDIR|$TMUX|$HOME"'])).stdout;
  if (remote !== `${sandbox.env.TMUX_TMPDIR}||${sandbox.home}`) throw new Error(`remote environment is not the sandbox's: ${remote}`);
  const sshBin = path.join(sandbox.root, 'ssh-bin');
  await mkdir(sshBin);
  await writeFile(path.join(sshBin, 'ssh'), `#!/bin/sh\ncase "$1" in -F|-V) exec /usr/bin/ssh "$@";; esac\nexec /usr/bin/ssh -F ${JSON.stringify(loopback.configPath)} "$@"\n`, { mode: 0o700 });
  await writeFile(path.join(sandbox.profile, 'workspaces.json'), JSON.stringify([{ ...folder, kind: 'ssh', host }], null, 2));
  sandbox.env.LECTERN_TEST_SSH_CONTROL_ROOT = sshRoot;
  ({ app } = await launchApp({ ...sandbox, env: { ...sandbox.env, PATH: `${sshBin}:${sandbox.env.PATH}` } }, { output }));
  const page = await app.firstWindow(), driver = ui(page, sandbox);
  const diagnostics = path.join(output, 'diagnostics');
  const answers = {};
  const options = ['Alpha', 'Beta', 'Gamma', 'Delta'].map(label => ({ label, description: `The ${label.toLowerCase()} option.` }));
  for (const name of ['ask-four', 'ask-other']) api.script(name, ({ step, toolResults }) => {
    if (step === 0) return { blocks: [{ type: 'text', text: 'One question.' }, { type: 'tool_use', name: 'AskUserQuestion',
      input: { questions: [{ header: 'Pick', question: 'Which one?', multiSelect: false, options }] } }] };
    answers[name] = toolResults.map(result => result.text).join('\n');
    return { text: `Done (ccm-${name}-done).` };
  });
  const card = page.locator(sel.question);
  const idle = () => page.waitForFunction(selector => document.querySelector(selector)?.getAttribute('aria-busy') === 'false', sel.question, { timeout: 60_000 });
  /** One click on the card, timed until `done` resolves, with the remote commands meanwhile. */
  const step = async (name, click, done) => {
    await idle();
    const from = Date.now();
    await click();
    await done();
    const to = Date.now();
    await new Promise(resolve => setTimeout(resolve, 1500));
    const result = { name, ms: to - from, commands: await commands(diagnostics, from, to) };
    report.steps.push(result);
    log(`${name}: ${result.ms} ms, ${result.commands.total} remote commands ${JSON.stringify(result.commands.tags)}`);
  };
  await driver.openDraft(folder.name);
  await driver.send('hello');
  await driver.waitReply('OK.', { timeout: 120_000 });
  log(`chat ${await driver.activeSessionId()}`);
  for (let round = 1; round <= 2; round++) {
    await driver.waitStatus('idle', 30_000);
    await driver.send(`Ask me ccm:ask-four round ${round}`);
    await card.waitFor({ timeout: 60_000 });
    await step('third of four', () => card.locator('button.question-option[data-question-number="3"]').click(),
      () => card.waitFor({ state: 'detached', timeout: 60_000 }));
    await driver.waitReply('ccm-ask-four-done', { timeout: 60_000 });
    if (!/Gamma/u.test(answers['ask-four'])) throw new Error(`answered ${answers['ask-four']}`);
    delete answers['ask-four'];
  }
  await driver.waitStatus('idle', 30_000);
  await driver.send('Ask me ccm:ask-other');
  await card.waitFor({ timeout: 60_000 });
  await step('focus Type something', () => card.locator('button.question-option[data-question-number="5"]').click(),
    () => card.locator('.question-editor textarea').waitFor({ timeout: 60_000 }));
  await card.locator('.question-editor textarea').fill('Herbal water');
  await step('write the answer', () => card.getByRole('button', { name: '写入原屏' }).click(),
    () => card.getByRole('button', { name: '采用自定义回答' }).waitFor({ timeout: 60_000 }));
  await step('use it', () => card.getByRole('button', { name: '采用自定义回答' }).click(),
    () => card.waitFor({ state: 'detached', timeout: 60_000 }));
  await driver.waitReply('ccm-ask-other-done', { timeout: 60_000 });
  if (!/Herbal water/u.test(answers['ask-other'])) throw new Error(`answered ${answers['ask-other']}`);
} catch (error) {
  report.error = String(error?.stack ?? error);
  console.error(error);
  process.exitCode = 1;
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await app?.close().catch(() => {});
  lagged?.close();
  loopback?.stop();
  const leftovers = await sandbox.close({ keep: args.includes('--keep') });
  if (leftovers.length) console.log('leftover processes:', leftovers);
  await api.close();
}
