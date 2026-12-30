// Compare the same synthetic conversation with and without the optional
// status line, bypassing SSH, Lectern's controller and its renderer.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { parseAgyScreen } from '../src/agy/screen.ts';
import { agyStatusLineLaunch } from '../src/agy/status-line.ts';
import { quoteShell } from '../src/backend/transport.ts';
import { startGateway } from './agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from './agy-matrix/sandbox.mjs';
import { benchmarkPrompt, profilePane } from './fixtures/cli-profile.mjs';
import { offlineEnv } from './fixtures/offline-env.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';

const { values } = parseArgs({ options: {
  turns: { type: 'string', default: '8' },
  'interval-ms': { type: 'string', default: '2600' },
  status: { type: 'boolean', default: false },
} });
const turns = Number(values.turns), interval = Number(values['interval-ms']), { status } = values;
assert.ok(Number.isSafeInteger(turns) && turns > 0 && turns <= 3000, 'turns');
assert.ok(Number.isSafeInteger(interval) && interval > 0 && interval <= 2147483647, 'interval-ms');
assert.equal(process.platform, 'linux', 'This probe measures the private pane via /proc');
assert.deepEqual(Object.keys(networkInterfaces()), ['lo'], 'Run in an isolated loopback-only network namespace');
const binary = findAgy();
assert.ok(binary, 'Expected a locally installed agy');
const started = performance.now();
const log = row => console.log(JSON.stringify({ ms: Math.round(performance.now() - started), status, ...row }));

async function wait(read, stage, delay = 40) {
  const end = Date.now() + 45000;
  do {
    const item = read();
    if (item) return item;
    await pause(delay);
  } while (Date.now() < end);
  throw Error('Timed out waiting for ' + stage);
}

async function run(fake, sandbox, server) {
  const { tmux, env } = server;
  const cwd = sandbox.folder('project').path;
  sandbox.trust([cwd]);
  function capture() {
    const text = tmux('capture-pane', '-p', '-t', 'p');
    return { text, ...parseAgyScreen(text) };
  }
  const ready = () => {
    const snap = capture();
    return !snap.busy && !snap.dialog && snap.composer?.empty ? snap : undefined;
  };
  const nonce = randomUUID().replaceAll('-', '');
  const activeStatus = () => !!tmux('show-options', '-p', '-qv', '-t', 'p', '@lectern_agy_status_' + nonce).trim();
  const version = execFileSync('tmux', ['-V'], { env, encoding: 'utf8', timeout: 15000 }).trim();
  const { register, settings } = agyStatusLineLaunch(nonce, version);
  const exec = 'exec ' + quoteShell(binary);
  const command = status ? register + '; ' + exec + ' --settings ' + quoteShell(settings) : exec;
  tmux('new-session', '-d', '-s', 'p', '-x', '120', '-y', '40', '-c', cwd, 'sh -c ' + quoteShell(command));
  await wait(ready, 'initial screen', 90);
  const pid = Number(tmux('display-message', '-p', '-t', 'p', '#{pane_pid}'));
  assert.ok(Number.isSafeInteger(pid) && pid > 1);
  const sample = profilePane(pid, 'agy');
  const stats = turn => {
    const pane = sample();
    assert.equal(pane.paneNameMatchesCli, true);
    log({ turn, ...pane });
  };
  stats(0);
  if (status) await wait(activeStatus, 'status line');
  const main = () => fake.requests.filter(r => !r.title);
  let batch = [];
  for (let index = 0; index < turns; index++) {
    const began = Date.now();
    const prompt = benchmarkPrompt('agy', index);
    assert.equal(main().length, 0);
    tmux('set-buffer', '-b', 'fixture', prompt, ';', 'paste-buffer', '-p', '-d', '-b', 'fixture', '-t', 'p');
    await pause(45);
    await wait(() => capture().composer?.text === prompt, 'echo', 20);
    const entered = Date.now();
    tmux('send-keys', '-t', 'p', 'Enter');
    const row = await wait(() => main()[0], 'gateway', 25);
    assert.equal(row.request, prompt);
    await wait(() => ready()?.text.includes('REPLY to: ' + prompt), 'reply', 45);
    assert.equal(main().length, 1);
    assert.ok(row.arrived >= entered && row.bodyBytes > 0);
    const accepted = Date.parse(row.at);
    batch.push({ arrival: row.arrived - entered, gateway: accepted - row.arrived,
      body: row.bodyBytes, wire: row.wireBytes, reply: Date.now() - accepted, round: Date.now() - began });
    fake.requests.length = 0;
    const turn = index + 1;
    if (turn % 50 === 0 || turn === turns) {
      const mean = k => Number((batch.reduce((s, r) => s + r[k], 0) / batch.length).toFixed(2));
      log({ through: turn, count: batch.length, avg: Object.fromEntries(Object.keys(batch[0]).map(k => [k, mean(k)])) });
      stats(turn);
      batch = [];
    }
    if (turn < turns) await pause(Math.max(50, interval - (Date.now() - began)));
  }
  assert.equal(activeStatus(), status);
  await pause(1500);
  assert.equal(main().length, 0);
  log({ passed: turns });
}

const fake = await startGateway({ profile: true });
let sandbox, server;
try {
  sandbox = agySandbox({ gatewayPort: fake.port });
  const env = { ...offlineEnv(process.env, sandbox.home), ...sandbox.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' };
  server = createPrivateTmux(join(sandbox.root, 'tmux'), { env, name: 'control' });
  await run(fake, sandbox, server);
} finally {
  try {
    if (server) await stopAgyServer(server);
  } finally {
    try { server?.cleanup(); sandbox?.remove(); }
    finally { await fake.close(); }
  }
}
