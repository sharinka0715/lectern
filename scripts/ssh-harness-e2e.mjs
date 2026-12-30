// npm run test:ssh:harness [-- --agent codex --turns 450 --interval-ms 8000 --lag-ms 60 --reconnect-every 100]
// Actual CLI + tmux + OpenSSH. No selectable hostname, existing SSH config or model account.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { Backend } from '../src/backend/index.ts';
import { Controller } from '../src/main/controller.ts';
import { SessionViews } from '../src/main/session-views.ts';
import { WorkspaceStore } from '../src/main/store.ts';
import { configureDiagnostics, closeDiagnostics, flushDiagnostics, getDiagnosticsInfo } from '../src/diagnostics/index.ts';
import { codexWorld } from '../tests/helpers/codex-sandbox.ts';
import { startLoopback, waitUntil } from './fixtures/loopback-ssh.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { benchmarkPrompt, profilePane } from './fixtures/cli-profile.mjs';
import { offlineEnv } from './fixtures/offline-env.mjs';
import { startFakeApi, textOf } from './cc-matrix/fake-api.mjs';
import { createSandbox } from './cc-matrix/sandbox.mjs';
import { startGateway } from './agy-matrix/fake-gateway.mjs';
import { agySandbox } from './agy-matrix/sandbox.mjs';

const { values } = parseArgs({ options: {
  ...Object.fromEntries(['agent', 'turns', 'interval-ms', 'lag-ms', 'idle-seconds', 'refreshes', 'reconnect-every'].map(name => [name, { type: 'string' }])),
  jitter: { type: 'boolean', default: false },
  profile: { type: 'boolean', default: false },
  persistent: { type: 'boolean', default: false },
  reconnect: { type: 'boolean', default: false },
} });
const agents = ['claude', 'agy', 'codex'];
if (values.agent !== undefined) assert.ok(agents.includes(values.agent), 'Expected --agent claude, agy or codex');
function number(key, fallback) {
  const value = Number(values[key] ?? fallback);
  assert.ok(Number.isSafeInteger(value) && value >= 0 && value <= 2147483647 && values[key]?.trim() !== '', key);
  return value;
}
const turns = number('turns', 4), interval = number('interval-ms', 0), lag = number('lag-ms', 60);
const idle = number('idle-seconds', 0), refreshes = number('refreshes', 10);
assert.ok(turns > 0, 'turns must be positive');
assert.ok(refreshes > 0, 'refreshes must be positive');
assert.ok(!values.jitter || lag <= 2147483647 - 740, 'lag-ms with jitter');
const host = 'lectern-loopback';
const every = number('reconnect-every', 0);
assert.ok(values['reconnect-every'] === undefined || every > 0, 'reconnect-every must be positive');
const reconnecting = values.reconnect || every > 0;
const persistent = values.persistent || reconnecting;
const gateAt = i => reconnecting && (!i || (every && i % every === 0)) ? 'offline-reply-' + i : undefined;
const holds = new Map();
const reply = prompt => ({ text: 'REPLY to: ' + prompt, gate: holds.get(prompt) });
const execute = (cmd, args, env) => execFileSync(cmd, args, { env, timeout: 15000, encoding: 'utf8' }).trim();
const message = (agent, index) => benchmarkPrompt(agent, index, reconnecting);

async function sandbox(agent, root) {
  const env = offlineEnv(process.env, root);
  const binary = await realpath(execute('sh', ['-c', `command -v ${agent}`], env));
  const fake = agent === 'claude' ? await startFakeApi()
    : agent === 'agy' ? await startGateway({ profile: values.profile }) : undefined;
  if (!fake) {
    const world = await codexWorld({ apply: false, binary });
    if (reconnecting) world.fake.plans.recover = [({ text }) => reply(text)];
    return { ...world, cwd: world.sandbox.work, binary };
  }
  try {
    if (agent === 'agy') {
      const sandbox = agySandbox({ gatewayPort: fake.port });
      const cwd = sandbox.folder('project').path;
      sandbox.trust([cwd]);
      return { fake, sandbox, binary, cwd, cleanup: async () => { try { sandbox.remove(); } finally { await fake.close(); } } };
    }
    // Match the fresh request even when Claude attaches system reminders.
    fake.script('ssh', ({ messages }) => {
      const latest = messages.findLast(m => m.role === 'user');
      const prompt = textOf(latest?.content).match(/ccm:ssh benchmark \d+ 多轮会话(?: 🐾)?/u)?.[0];
      return prompt ? reply(prompt) : { text: 'Unexpected request' };
    });
    const version = execute(binary, ['--version'], env).match(/\d+\.\d+\.\d+/)?.[0];
    assert.ok(version, 'Cannot read Claude Code version');
    const sandbox = await createSandbox({ version, binary, api: fake });
    return { fake, sandbox, binary, cwd: sandbox.work, cleanup: async () => {
      try { await sandbox.close(); } finally { await fake.close(); }
    } };
  } catch (error) {
    await fake.close();
    throw error;
  }
}

async function remoteEnv(worlds, server) {
  const env = {};
  // Each CLI has a separate config root. agy uses HOME directly, so the common
  // login shell lives in its empty sandbox. The other two use explicit overrides.
  for (const { sandbox } of worlds.values()) {
    assert.equal(sandbox.env.HOME, join(sandbox.root, 'home'));
    Object.assign(env, sandbox.env);
  }
  if (worlds.has('agy')) env.HOME = worlds.get('agy').sandbox.home;
  for (const key of ['PATH', 'USER', 'LOGNAME', 'SHELL', 'DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS',
    'XAUTHORITY', 'XDG_RUNTIME_DIR', 'ELECTRON_MIRROR']) delete env[key];
  const bin = join(env.HOME, '.local', 'bin');
  await mkdir(bin, { recursive: true });
  for (const [agent, world] of worlds) {
    if (agent !== 'claude' || env.HOME !== world.sandbox.home) await symlink(world.binary, join(bin, agent));
  }
  await symlink(process.execPath, join(bin, 'node'));
  // macOS lacks a C.UTF-8 locale; falling back to C makes tmux mangle CJK/emoji prompts and perl warn.
  const locale = process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8';
  return { ...env, TMUX_TMPDIR: server.dir, LANG: locale, LC_ALL: locale };
}

function memory() {
  global.gc?.();
  const { rss, heapUsed, arrayBuffers } = process.memoryUsage();
  return { rssMiB: Math.round(rss / 1048576), heapMiB: +(heapUsed / 1048576).toFixed(1),
    buffersMiB: +(arrayBuffers / 1048576).toFixed(1), ...(values.profile && { driverCpuMs: driverCpu() }) };
}
function driverCpu() {
  const { user, system } = process.cpuUsage();
  return Math.round((user + system) / 1000);
}
const p95 = samples => [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * 0.95) - 1] ?? 0;

// All harnesses share one private master. Disconnect only after their
// inputs have finished and the model services are holding every reply.
function sharedReconnect(worlds, backend, views, target, log) {
  const active = [...worlds.values()];
  const folders = new Set(worlds.keys());
  let round, completed = 0;
  async function resume(batch) {
    const { index, gate } = batch;
    assert.equal(index, completed * every, 'recover at the requested interval');
    try {
      await waitUntil(() => batch.arrived === active.length && active.every(w => w.fake.waiting(gate)),
        `not all replies reached gate ${index}`, 60000);
      for (const world of active) assert.equal(world.fake.waiting(gate), 1);
      assert.equal(await backend.sshMasterState(target), 'private');
      assert.equal(await backend.disconnectSsh(target, () => {
        views.setSshDisconnected(folders, true);
      }), 'disconnected');
      assert.equal((await backend.checkSshConnection(target)).disconnected, true);
      for (const world of active) world.fake.release(gate);
      await pause(350);
      for (const { ws, session } of active) {
        const snapshot = views.forSession(ws.id, session.id).currentSnapshot;
        assert.equal(snapshot.status, 'offline');
        assert.equal(snapshot.nativeInputReady, false);
        const received = snapshot.messages.filter(m => m.role === 'assistant' && m.text);
        assert.equal(received.length, index, 'retain exactly the earlier replies while offline');
        if (index) assert.equal(received.at(-1).text, 'REPLY to: ' + message(ws.id, index - 1));
      }
      assert.deepEqual(await backend.checkSshConnection(target, true), { ok: true });
      assert.equal(await backend.sshMasterState(target), 'private');
      views.setSshDisconnected(folders, false);
      completed++;
      log({ reconnected: true, turn: index + 1, pendingReplies: active.length });
    } finally {
      for (const world of active) world.fake.release(gate);
    }
  }
  return {
    check() {
      assert.equal(completed, every ? Math.ceil(turns / every) : 1, 'all requested disconnects ran');
      assert.equal(holds.size, 0, 'no reply still held');
    },
    // A slower CLI may drift over hundreds of turns. Wait before sending,
    // outside the timing sample and before any response timeout starts.
    align: index => waitUntil(() => {
      if (active.some(w => w.failed)) throw new Error('another harness failed before reconnect');
      return active.every(w => w.turn === index + 1);
    }, `waiting for the harnesses before turn ${index + 1}`, 120000),
    resume(index, gate) {
      if (index !== round?.index) round = { index, gate, arrived: 0 };
      round.arrived++;
      return round.pending ??= resume(round);
    },
  };
}

async function exercise(agent, world, backend, views, session, log, reconnect) {
  const { ws } = world;
  const slot = agent + ':primary';
  const prompt = i => message(agent, i);
  const answer = i => `REPLY to: ${prompt(i)}`;
  const mainRequests = () => world.fake.requests.filter(r => agent === 'agy' ? !r.title : r.kind === 'main');
  const counts = new Map();
  let commands = 0, sent = 0, received = 0, requests = 0, reloads = 0;
  // Limit the optional breakdown to one batch. Keep timings and sizes, never prompts.
  const batch = new Map();
  function time(tag, ms, bytes = 0) {
    const sample = batch.get(tag) ?? { ms: [], bytes: 0 };
    sample.ms.push(ms);
    sample.bytes += bytes;
    batch.set(tag, sample);
  }
  function finishBatch(turn) {
    const timings = {};
    for (const [tag, { ms, bytes }] of batch) {
      const mean = ms.reduce((sum, n) => sum + n, 0) / ms.length;
      timings[tag] = { n: ms.length, meanMs: +mean.toFixed(1), p95ms: Math.round(p95(ms)), bytes };
    }
    log({ through: turn, timings });
    batch.clear();
  }
  world.record = (script, options, result, elapsed) => {
    const tag = options?.tag ?? 'other';
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
    if (values.profile && world.turn && !world.settled) time(tag, elapsed, result.stdout.length);
    commands++;
    if (String(result.stderr).includes('lectern: reloading unverified tmux buffer')) reloads++;
    sent += Buffer.byteLength(script);
    received += result.stdout.length;
  };
  await views.watch(ws.id, session.id, slot);
  const controller = views.forSession(ws.id, session.id);
  const ready = async completed => waitUntil(() => {
    const snap = controller.currentSnapshot;
    if (snap?.error) throw Error(snap.error);
    if (snap?.status !== 'idle' || !snap.nativeInputReady || !snap.paneId) return;
    const last = snap.messages.at(-1);
    if (completed && (last?.role !== 'assistant' || last.source !== 'jsonl' || !last.text)) return;
    if (snap.messages.length >= completed * 2) return snap;
  }, `${agent} did not settle after ${completed} turns`, process.platform === 'darwin' ? 90000 : 45000);

  const { panePid } = await ready(0);
  assert.ok(Number.isSafeInteger(panePid) && panePid > 0);
  const paneStats = values.profile ? profilePane(panePid, agent) : () => ({});
  const durations = [];
  const stats = async turn => {
    await flushDiagnostics();
    const { lastError, droppedEvents } = getDiagnosticsInfo();
    log({ turn, requests, commands, reloads, droppedEvents, ...memory(), p95ms: p95(durations),
      ...((turn % 50 === 0 || turn === turns) && paneStats()),
      ...(turn >= 100 && { first50p95ms: p95(durations.slice(0, 50)), last50p95ms: p95(durations.slice(-50)) }) });
    assert.ok(!lastError, lastError);
    assert.equal(droppedEvents, 0);
  };

  await stats(0);
  for (let i = 0; i < turns; i++) {
    world.turn = i + 1;
    const gate = gateAt(i);
    if (gate) {
      await reconnect.align(i);
      holds.set(prompt(i), gate);
      if (agent === 'agy') world.fake.plans[prompt(i)] = [{ chunks: [reply(prompt(i))] }];
    }
    const start = performance.now();
    const wallStart = Date.now();
    await controller.sendMessage(ws.id, session.id, prompt(i));
    if (values.profile) time('submit', performance.now() - start);
    if (gate) {
      await reconnect.resume(i, gate);
      holds.delete(prompt(i));
      if (agent === 'agy') delete world.fake.plans[prompt(i)];
    }
    const snap = await ready(i + 1);
    const wallEnd = Date.now();
    durations.push(Math.round(performance.now() - start));
    assert.equal(snap.messages.length, (i + 1) * 2);
    assert.equal(snap.messages.at(-2).text, prompt(i));
    assert.equal(snap.paneId, session.paneId);
    assert.equal(snap.panePid, panePid, 'still attached to the original CLI process');
    assert.equal(snap.messages.at(-1).text, answer(i), 'the reply must match this turn and harness');
    const main = mainRequests();
    assert.equal(main.length, 1, 'one model request per turn, excluding titles and other side requests');
    if (values.profile) {
      const at = main[0].at;
      const accepted = typeof at === 'number' ? at : Date.parse(at);
      assert.ok(Number.isFinite(accepted), 'fake server recorded the request time');
      if (agent === 'agy') {
        const { arrived, wireBytes, bodyBytes } = main[0];
        assert.ok(Number.isFinite(arrived) && wireBytes > 0 && bodyBytes > 0);
        time('arrival', arrived - wallStart, wireBytes);
        time('gateway', accepted - arrived, bodyBytes);
      }
      time('request', accepted - wallStart);
      time('reply', wallEnd - accepted);
      time('round', durations.at(-1));
      if ((i + 1) % 50 === 0 || i + 1 === turns) finishBatch(i + 1);
    }
    requests += world.fake.requests.length;
    // A mock can keep entire request histories. Drop them so the benchmark measures the reader.
    world.fake.requests.length = 0;
    if ((i + 1) % 10 === 0 || i + 1 === turns) await stats(i + 1);
    if (i + 1 < turns) {
      const hide = i % 10 === (turns < 10 ? 0 : 8);
      if (hide) views.release(slot);
      await pause(Math.max(hide ? 250 : 50, interval - (performance.now() - start)));
      if (hide) {
        await views.watch(ws.id, session.id, slot);
        assert.equal(views.forSession(ws.id, session.id), controller, 'kept reader survives switching away');
        await ready(i + 1);
      }
    }
  }
  world.settled = true;
  const snap = controller.currentSnapshot;
  assert.deepEqual(snap.messages.filter(m => m.role === 'user').map(m => m.text), Array.from({ length: turns }, (_, i) => prompt(i)));
  assert.deepEqual(snap.messages.filter(m => m.role === 'assistant').map(m => m.text), Array.from({ length: turns }, (_, i) => answer(i)));
  const start = performance.now();
  counts.clear(); sent = received = commands = 0;
  for (let i = 0; i < refreshes; i++) {
    const fresh = await controller.refresh(ws.id, session.id);
    assert.equal(fresh.status, 'idle', fresh.error);
    assert.equal(fresh.messages.length, 2 * turns);
    if ((i + 1) % 50 === 0 && i + 1 < refreshes) log({ refreshed: i + 1, refreshes, commands, elapsedMs: Math.round(performance.now() - start) });
  }
  log({ refreshes, commands, sent, received, tags: Object.fromEntries(counts), meanMs: Math.round((performance.now() - start) / refreshes) });
  if (agent === 'claude') {
    assert.ok(counts.get('session.poll') > 0);
    assert.equal(counts.get('tmux.session_capture') ?? 0, 0, 'Managed pane capture takes no extra SSH command');
  }
  counts.clear(); sent = received = commands = 0;
  if (values.profile && idle) log({ idleMs: 0, ...paneStats() });
  const cpu = process.cpuUsage(), before = performance.now();
  for (let seconds = 1; seconds <= idle; seconds++) {
    await pause(1000);
    const live = controller.currentSnapshot;
    assert.equal(live.status, 'idle', live.error);
    assert.equal(live.paneId, session.paneId);
    assert.equal(live.panePid, panePid);
    assert.equal(live.messages.length, 2 * turns);
    assert.equal(live.messages.at(-1)?.text, answer(turns - 1));
    if (seconds % 30 === 0 || seconds === idle) {
      const elapsed = process.cpuUsage(cpu);
      log({ idleMs: Math.round(performance.now() - before), commands, tags: Object.fromEntries(counts), sent, received,
        cpuMs: Math.round((elapsed.user + elapsed.system) / 1000), ...memory(), ...paneStats() });
    }
  }
  await flushDiagnostics();
  const { lastError, droppedEvents } = getDiagnosticsInfo();
  assert.ok(!lastError, lastError);
  assert.equal(droppedEvents, 0);
  assert.equal(mainRequests().length, 0, 'no replay during refresh or idle');
  views.releaseWindow(agent);
  assert.equal(views.peekSnapshot(ws.id, session.id), undefined, 'closing the last tab releases its reader');
  assert.equal(snap.panePid, panePid);
  await backend.closeSession(ws, session.id, snap.paneId, snap.panePid, false);
}

async function verify(selected) {
  const root = await realpath(await mkdtemp('/tmp/lt-ssh-'));
  // Mutate the process environment so native APIs such as homedir() see the same private HOME.
  const original = { ...process.env };
  const replaceEnv = env => {
    for (const key of Object.keys(process.env)) if (!Object.hasOwn(env, key)) delete process.env[key];
    Object.assign(process.env, env);
  };
  replaceEnv(offlineEnv(original, root));
  const server = createPrivateTmux(join(root, 'tmux'), { name: 'fixture' });
  const started = performance.now();
  const log = (data, agent = selected.join('+')) => console.log(agent, Math.round(performance.now() - started), JSON.stringify(data));
  const worlds = new Map();
  let ssh, views, backend;
  try {
    for (const agent of selected) worlds.set(agent, await sandbox(agent, root));
    const env = await remoteEnv(worlds, server);
    ssh = await startLoopback({ root, env, alias: host });
    const echo = execute('ssh', ['-F', ssh.configPath, host, 'printf "%s|%s" "$HOME" "$TMUX_TMPDIR"'], process.env);
    assert.equal(echo, env.HOME + '|' + server.dir);
    log({ turns, interval, lag, idle, refreshes, profile: values.profile, jitter: values.jitter, persistent, reconnect: reconnecting, every });
    configureDiagnostics({ directory: join(root, 'logs'), captureContent: true });
    backend = new Backend({ tmuxSocket: 'fixture', sshConfigPath: ssh.configPath, sshControlRoot: root,
      ...(persistent ? { sshUserData: root, reuseSshConnections: true, sshKeepAliveSeconds: 3600 }
        : { reuseSshConnections: false, sshKeepAliveSeconds: 0 }) });
    const store = new WorkspaceStore(root);
    const primary = new Controller(store, backend);
    const deliveries = new Map();
    views = new SessionViews(primary, (snapshot, slots) => {
      assert.deepEqual([...slots], [snapshot.workspaceId + ':primary'], 'only the matching window receives this transcript');
      deliveries.set(snapshot.workspaceId, snapshot.sessionId);
    });
    const run = backend.transport.run.bind(backend.transport);
    const operations = new Map();
    backend.transport.run = async (workspace, script, options) => {
      // Repeatable variation per workspace, independent of how the three CLIs interleave.
      const count = (operations.get(workspace.id) ?? 0) + 1;
      operations.set(workspace.id, count);
      const delay = lag + (values.jitter ? (count * 43) % 101 + (count % 71 === 0 ? 640 : 0) : 0);
      if (delay) await pause(delay);
      const sentAt = performance.now();
      const result = await run(workspace, script, options);
      assert.doesNotMatch(String(result.stderr), /no buffer lectern-/i, 'tmux lost a staged input');
      worlds.get(workspace.id)?.record?.(script, options, result, performance.now() - sentAt);
      return result;
    };
    for (const [agent, world] of worlds) {
      world.ws = await store.save({ id: agent, name: agent, kind: 'ssh', host, cwd: world.cwd, ...(agent !== 'claude' && { agent }) });
      world.session = await primary.createSession(agent);
      views.setOpenChatsForWindow(agent, [{ workspaceId: agent, sessionId: world.session.id }], () => false);
    }
    const target = worlds.values().next().value.ws;
    if (persistent) assert.equal(await backend.transport.sshMasterState(target), 'private');
    const reconnect = reconnecting && sharedReconnect(worlds, backend, views, target, log);
    const runs = await Promise.allSettled([...worlds].map(async ([agent, world]) => {
      try {
        await exercise(agent, world, backend, views, world.session, data => log(data, agent), reconnect);
        log({ passed: true, turns }, agent);
      } catch (error) {
        world.failed = true;
        // Report immediately even when the other CLIs are in an hour-long run.
        log({ passed: false, turn: world.turn ?? 0, error: String(error) }, agent);
        throw error;
      }
    }));
    if (persistent) assert.equal(await backend.transport.disconnectSsh(target, () => undefined), 'disconnected');
    const failures = runs.flatMap((run, index) => run.status === 'rejected'
      ? [{ agent: [...worlds.keys()][index], reason: run.reason }] : []);
    if (failures.length) {
      const primary = failures.filter(f => f.reason?.message !== 'another harness failed before reconnect');
      const shown = primary.length ? primary : failures;
      for (const { agent, reason } of shown) console.error(`[${agent}]`, reason);
      throw new Error(shown.map(({ agent, reason }) => `[${agent}] ${reason?.message ?? reason}`).join(' | '));
    }
    if (reconnecting) reconnect.check();
    for (const [agent, world] of worlds) assert.equal(deliveries.get(agent), world.session.id);
    assert.equal(views.liveSnapshots().length, 0, 'no background readers left after closing every window');
    log({ closed: true, ...memory() });
  } finally {
    // Early failures must also retire this test profile's private master.
    backend?.transport.setKeepAliveSeconds(0);
    try { await views?.dispose(); }
    finally {
      try { server.killAll(); }
      finally {
        ssh?.stop();
        try {
          const results = await Promise.allSettled([...worlds.values()].map(world => world.cleanup()));
          const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
          if (errors.length) throw new AggregateError(errors, 'Failed to remove CLI fixtures');
        }
        finally {
          replaceEnv(original);
          try { await closeDiagnostics(); }
          finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
        }
      }
    }
  }
  worlds.clear();
  await pause(0);
  log({ passed: true, ...memory() });
}

await verify(values.agent ? [values.agent] : agents);
