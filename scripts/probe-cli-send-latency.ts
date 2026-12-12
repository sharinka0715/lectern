// npx tsx scripts/probe-cli-send-latency.ts [--latency 250] [--rounds 3] [--output dir]
// A measurement, not a test (in no suite): sending and stopping in a running conversation of each CLI with every
// target command `--latency` ms late, as over SSH, through Lectern's Backend: Claude Code's side is the demo's mock
// (scripts/mock-claude.mjs, the same driver code as with Claude Code), Antigravity CLI and Codex CLI run for real in
// their sandboxes against their loopback fakes, each in a private tmux. For each: a send (until sendMessage returns;
// until a read shows the prompt) and a stop of a held reply (until turnAction returns; until a read shows the turn
// stopped), with the target commands each took. No real model request. report.json and report.md in --output.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Backend, type ReadResult } from '../src/backend';
import { Transport, type CommandOptions } from '../src/backend/transport';
import type { Workspace } from '../src/shared/types';
import { isolateTmux } from '../tests/helpers/private-tmux';
import { startGateway } from './agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from './agy-matrix/sandbox.mjs';
import { startFakeCodex } from './codex-matrix/fake-codex.mjs';
import { codexSandbox, findCodex, stopCodexServer } from './codex-matrix/sandbox.mjs';

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const LATENCY = Number(option('--latency', '250')), ROUNDS = Number(option('--rounds', '3')), CLIS = option('--clis', 'claude,agy,codex').split(',');
const output = path.resolve(option('--output', path.join('test-results', 'cli-send-latency-probe')));
const started = Date.now();
const log = (line: string) => console.log(`[${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s] ${line}`);
const meter = { commands: 0, delay: 0 };
const run = Transport.prototype.run;
Transport.prototype.run = async function (this: Transport, workspace: Workspace, script: string, options: CommandOptions = {}) {
  if (meter.delay) await new Promise(resolve => setTimeout(resolve, meter.delay));
  meter.commands++;
  return run.call(this, workspace, script, options);
};
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until<T>(read: () => Promise<T | undefined>, what: string, timeout = 60_000): Promise<T> {
  for (const end = Date.now() + timeout; ;) {
    const value = await read().catch(() => undefined);
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(100);
  }
}
interface Timed { ms: number; commands: number }
async function timed(work: () => Promise<unknown>): Promise<Timed> {
  const commands = meter.commands, at = performance.now();
  await work();
  return { ms: Math.round(performance.now() - at), commands: meter.commands - commands };
}
const busy = (result: ReadResult) => result.nativeStatus === 'busy' || result.session.status === 'working';

/** One CLI's rounds: send a message (to the prompt shown), then stop a held reply (to the turn shown stopped). */
async function measure(label: string, backend: Backend, workspace: Workspace, held: string, marker = '') {
  const { id } = await backend.createSession(workspace);
  const read = () => backend.readSession(workspace, id, false, [], true);
  const transcript: string[] = [];
  const shows = async (text: string) => { const result = await read(); transcript.push(result.jsonl.toString('utf8')); return transcript.join('').includes(text) ? result : undefined; };
  let lastRead: ReadResult | undefined;
  const idle = () => until(async () => { const result = lastRead = await read(); return result.active && !busy(result) && result.nativeStatus !== 'waiting' ? result : undefined; }, `${label} idle`)
    .catch(error => { console.error('LAST', JSON.stringify({ native: lastRead?.nativeStatus, status: lastRead?.session.status, screen: lastRead?.terminalFrame?.ansi?.replace(/\x1b\[[0-9;]*m/g, '').split('\n').filter(Boolean).slice(-12) })); throw error; });
  await idle();
  await sleep(1500);
  const rows: Record<string, unknown>[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    await idle();
    // (`marker`: the fake's plan for it, else the fake answers by the newest prompt that names one: the held one.)
    const text = `latency probe ${round} ${Date.now()}${marker}`;
    meter.delay = LATENCY;
    const sendAt = performance.now();
    const send = await timed(() => backend.sendMessage(workspace, id, text));
    await until(() => shows(text), `${label} prompt ${round}`);
    const seen = Math.round(performance.now() - sendAt);
    meter.delay = 0;
    await idle();
    await backend.sendMessage(workspace, id, `${held} ${round}`);
    const running = await until(async () => { const result = await read(); return busy(result) && result.session.paneId ? result : undefined; }, `${label} held reply`);
    await sleep(800);
    meter.delay = LATENCY;
    const stopAt = performance.now();
    // A guard that saw the screen change (a streaming frame) refuses with nothing sent; the controller reads again and
    // retries: so here, at most three times (the time counts from the first try).
    const stop = await timed(async () => {
      for (let attempt = 0; ; attempt++) {
        try { return await backend.turnAction(workspace, id, running.session.paneId!, running.panePid!, { kind: 'stop' }); }
        catch (error) { if (attempt >= 2) throw error; await read(); }
      }
    });
    await until(async () => { const result = await read(); return !busy(result) ? result : undefined; }, `${label} stopped`);
    const stopped = Math.round(performance.now() - stopAt);
    meter.delay = 0;
    rows.push({ round, send, seen, stop, stopped });
    log(`${label} ${JSON.stringify(rows.at(-1))}`);
  }
  return rows;
}

const root = mkdtempSync('/tmp/lectern-cli-latency-');
const results: Record<string, unknown> = {};
const restore = (saved: Record<string, string | undefined>) => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; };
try {
  if (CLIS.includes('claude')) {
    // Claude Code's driver against the demo's mock.
    const config = path.join(root, 'claude'), cwd = path.join(root, 'claude-project');
    mkdirSync(config, { recursive: true }); mkdirSync(cwd, { recursive: true });
    const saved = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, LECTERN_MOCK_PRESENCE: process.env.LECTERN_MOCK_PRESENCE };
    // The mock writes Claude Code's session record from the start (its native state, as Claude Code's).
    Object.assign(process.env, { CLAUDE_CONFIG_DIR: config, LECTERN_MOCK_PRESENCE: '1' });
    const tmux = isolateTmux('lat-claude');
    const backend = new Backend({ tmuxSocket: 'lat-claude', claudeCommand: process.execPath, claudeArgs: [path.resolve('scripts/mock-claude.mjs'), '--fixture-config', config] });
    try { results['Claude Code（模拟）'] = await measure('claude', backend, { id: 'lat-claude', name: 'p', kind: 'local', cwd }, 'please wait mock-hold'); }
    finally { await backend.dispose(); tmux.kill(); tmux.cleanup(); restore(saved); }
  }
  const agy = findAgy();
  if (agy && CLIS.includes('agy')) {
    const gateway = await startGateway({ plans: { HOLD: [{ chunks: [{ text: 'Holding on.\n' }, { text: 'never', delay: 120_000 }] }] } });
    mkdirSync(path.join(root, 'agy'));
    const sandbox = agySandbox({ gatewayPort: gateway.port, root: path.join(root, 'agy') });
    const folder = sandbox.folder('project');
    sandbox.trust([folder.path]);
    const saved = Object.fromEntries(Object.keys(sandbox.env).map(key => [key, process.env[key]]));
    Object.assign(process.env, sandbox.env);
    const tmux = isolateTmux('lat-agy');
    const backend = new Backend({ tmuxSocket: 'lat-agy', claudeCommand: 'false', agyCommand: agy });
    try { results['Antigravity CLI'] = await measure('agy', backend, { id: 'lat-agy', name: 'p', kind: 'local', cwd: folder.path, agent: 'agy' }, 'HOLD please'); }
    finally { await backend.dispose(); await stopAgyServer(tmux); tmux.cleanup(); restore(saved); await gateway.close(); }
  } else log('agy is not installed');
  const codex = findCodex();
  if (codex && CLIS.includes('codex')) {
    const fake = await startFakeCodex({ plans: { hold: [{ chunks: [{ text: 'Holding on.\n' }, { text: 'never', delay: 120_000 }] }], quick: [{ text: 'Quick reply.' }] } });
    mkdirSync(path.join(root, 'codex'));
    const box = codexSandbox({ fake, binary: codex, root: path.join(root, 'codex') });
    const undo = box.apply();
    const tmux = isolateTmux('lat-codex');
    const backend = new Backend({ tmuxSocket: 'lat-codex', claudeCommand: 'false', codexCommand: codex });
    try { results['Codex CLI'] = await measure('codex', backend, { id: 'lat-codex', name: 'p', kind: 'local', cwd: box.work, agent: 'codex' }, 'hold it cx:hold', ' cx:quick'); }
    finally { await backend.dispose(); await stopCodexServer(tmux); tmux.cleanup(); undo(); await box.remove(); await fake.close(); }
  } else log('codex is not installed');
  mkdirSync(output, { recursive: true });
  writeFileSync(path.join(output, 'report.json'), JSON.stringify({ latencyMs: LATENCY, rounds: ROUNDS, results }, null, 2));
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const table = [`| CLI | 发送返回 | 发送条数 | 提问读到 | 停止返回 | 停止条数 | 读到已停 |`, '|---|---|---|---|---|---|---|',
    ...Object.entries(results).map(([cli, rows]) => { const r = rows as { send: Timed; seen: number; stop: Timed; stopped: number }[];
      return `| ${cli} | ${median(r.map(x => x.send.ms))} ms | ${median(r.map(x => x.send.commands))} | ${median(r.map(x => x.seen))} ms | ${median(r.map(x => x.stop.ms))} ms | ${median(r.map(x => x.stop.commands))} | ${median(r.map(x => x.stopped))} ms |`; })];
  writeFileSync(path.join(output, 'report.md'), `每条目标命令 +${LATENCY} ms，${ROUNDS} 轮中位数\n\n${table.join('\n')}\n`);
  console.log(table.join('\n'));
} finally {
  rmSync(root, { recursive: true, force: true });
}
