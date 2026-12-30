// npm run bench:conversation. No Electron, tmux, CLI or network. V8 sizes proxy
// the structured clone at both IPC boundaries, not bytes on a network socket.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as next } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { serialize } from 'node:v8';
import type { Backend } from '../src/backend';
import { Controller } from '../src/main/controller';
import { WorkspaceStore } from '../src/main/store';
import { closeDiagnostics, configureDiagnostics, flushDiagnostics, getDiagnosticsInfo } from '../src/diagnostics';
import { retainSnapshotKeys, SnapshotWireReceiver, SnapshotWireSender } from '../src/shared/snapshot-wire';
import { snapshotCompletionMeta } from '../src/shared/completion-meta';
import type { ChatMessage, SessionSnapshot, Workspace } from '../src/shared/types';
import { reuseMessages } from '../src/renderer/stable-messages';

const sessionId = '10000000-0000-4000-8000-000000000001';
const workspace: Workspace = { id: 'perf', name: 'Fixture', kind: 'local', cwd: '/tmp/perf' };
const line = (row: object) => JSON.stringify({ sessionId, cwd: workspace.cwd, ...row }) + '\n';
function pair(n: number, width: number) {
  const timestamp = new Date(1735000000000 + n * 2000).toISOString();
  return line({ type: 'user', uuid: 'u' + n, parentUuid: n ? 'a' + (n - 1) : null, timestamp, promptSource: 'typed',
    message: { role: 'user', content: 'Question ' + n } })
    + line({ type: 'assistant', uuid: 'a' + n, parentUuid: 'u' + n, timestamp, message: { role: 'assistant',
      id: 'm' + n, stop_reason: 'end_turn', content: [{ type: 'text', text: 'Response ' + n + 'a文B '.repeat(width / 4) }] } });
}

const quantile = (a: number[], q = 0.5) => +a.slice().sort((x, y) => x - y)[Math.floor(a.length * q)].toFixed(3);
type Mode = 'off' | 'meta' | 'raw';

export async function measureConversation(count: number, mode: Mode, loops = 14, screenLines = 0, width = 512) {
  const rows = Buffer.from(Array.from({ length: count }, (_, i) => pair(i, width)).join(''));
  const viewport = '❯ \n' + '─'.repeat(40) + '\n  ? for shortcuts\n';
  const screen = ('日常终端输出 ' + 'x'.repeat(101) + '\n').repeat(screenLines) + viewport;

  const directory = mkdtempSync(join(tmpdir(), 'lectern-measure-'));
  const bytes = () => readdirSync(directory).reduce((n, f) => n + statSync(join(directory, f)).size, 0);
  configureDiagnostics(mode === 'off' ? undefined : { directory, captureContent: mode === 'raw' });
  const sender = new SnapshotWireSender(), preload = new SnapshotWireReceiver(), renderer = new SnapshotWireReceiver();
  const target = {}, seen = new Map<string, number>();
  let first = true, append = '', previous: ChatMessage[] | undefined, source: ChatMessage[] | undefined;
  const backend = {
    resetRead() {}, dispose() {}, isSshDisconnected: () => false,
    async readSession() {
      const jsonl = first ? rows : Buffer.from(append), reset = first;
      first = false;
      append = '';
      return { session: { id: sessionId, title: 'Perf', mapping: 'exact', paneId: '%5', status: 'idle' }, panePid: 42,
        viewport, screen, nativeStatus: 'idle', active: true, jsonl, reset, hasMore: false,
        subagents: { files: [], revision: 1 }, subagentShells: { shells: [], revision: 1 } };
    },
  };
  const store = new WorkspaceStore(directory);
  const controller = new Controller(store, backend as unknown as Backend);
  const ipc: number[] = [], wire: number[] = [];
  controller.on('snapshot', (snapshot: SessionSnapshot) => {
    const start = performance.now();
    snapshotCompletionMeta(snapshot);
    const packet = sender.encode(target, snapshot);
    const raw = structuredClone(packet), hydrated = preload.decode(raw)!;
    const posted = preload.forwardFor(seen, raw, hydrated);
    const result = renderer.decode(structuredClone(posted))!;
    previous = reuseMessages(previous, result.messages, source);
    source = result.messages;
    ipc.push(performance.now() - start);
    wire.push(serialize(packet).byteLength);
    assert.ok(result.screen === snapshot.screen, 'Screen changed in transit');
  });
  async function poll() {
    const snapshot = await controller.refresh(workspace.id, sessionId);
    assert.ok(snapshot && !snapshot.error, snapshot?.error);
    await next();
  }
  try {
    await store.save(workspace);
    const at = performance.now();
    const snapshot = await controller.watchSession(workspace.id, sessionId);
    assert.ok(!snapshot.error, snapshot.error);
    assert.equal(snapshot.messages.length, count * 2);
    assert.ok(snapshot.screen === screen, 'Missing initial terminal');
    const openingMs = Math.round(performance.now() - at), firstPacketBytes = Math.max(...wire);
    for (let i = 0; i < 3; i++) await poll();
    const data = [];
    for (const phase of ['idle', 'append']) {
      await flushDiagnostics();
      global.gc?.();
      const durations: number[] = [], cpu = process.cpuUsage(), size = bytes();
      wire.length = ipc.length = 0;
      const heap = process.memoryUsage().heapUsed;
      for (let i = 0; i < loops; i++) {
        if (phase === 'append') append = pair(count + i, 64);
        const start = performance.now();
        await poll();
        durations.push(performance.now() - start);
      }
      await flushDiagnostics();
      const used = process.cpuUsage(cpu);
      global.gc?.();
      const expected = count + (phase === 'append' ? loops : 0);
      assert.equal(previous?.length, expected * 2);
      assert.equal(previous?.at(-2)?.text, 'Question ' + (expected - 1));
      assert.ok(wire.length >= loops);
      const { droppedEvents, lastError } = getDiagnosticsInfo();
      assert.ok(!lastError, lastError);
      data.push({ count, width, screenLines, mode, phase, loops, openingMs, firstPacketBytes,
        wireBytes: quantile(wire), largestPacketBytes: Math.max(...wire), logBytes: Math.round((bytes() - size) / loops),
        medianMs: quantile(durations), p95Ms: quantile(durations, 0.95), ipcMs: quantile(ipc),
        cpuMs: +((used.user + used.system) / (loops * 1000)).toFixed(2),
        heapDiffKiB: Math.round((process.memoryUsage().heapUsed - heap) / 1024), droppedEvents });
    }
    return data;
  } finally {
    await controller.dispose();
    await closeDiagnostics();
    configureDiagnostics();
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Isolate the strong references kept for delta decoding at both IPC hops.
 * No Controller, desktop UI or loaded transcript is retained by the fixture. */
export async function measureWireRetention() {
  const sender = new SnapshotWireSender(), bridge = new SnapshotWireReceiver(), ui = new SnapshotWireReceiver();
  const target = {}, seen = new Map<string, number>(), rows = 10_000, chats = 8;
  const heap = async () => {
    await next(); global.gc?.();
    await next(); global.gc?.();
    return process.memoryUsage().heapUsed;
  };
  function open(id: number, n: number) {
    const messages = Array.from({ length: n }, (_, i): ChatMessage => ({
      id: String(i), role: i % 2 ? 'user' : 'assistant', source: 'jsonl', status: 'complete', tools: [],
      text: Buffer.from('模拟回复'.repeat(70) + id + ' ' + i).toString(),
    }));
    const chat: SessionSnapshot = { workspaceId: 'group', sessionId: 'id' + id, messages, screen: 's'.repeat(100_000),
      status: 'working', activity: [] };
    for (let i = 0; i < 2; i++) {
      const raw = structuredClone(sender.encode(target, chat)), decoded = bridge.decode(raw)!;
      const snapshot = ui.decode(structuredClone(bridge.forwardFor(seen, raw, decoded)))!;
      assert.equal(snapshot.messages.length, n);
      assert.equal(snapshot.messages.at(-1)?.text, messages.at(-1)?.text);
    }
  }
  open(-1, 0);
  const start = await heap();
  for (let i = 0; i < chats; i++) open(i, rows);
  const loaded = await heap();
  const trim = sender.retain(target, [])!;
  bridge.decode(trim);
  retainSnapshotKeys(seen, trim._keepSnapshots);
  ui.decode(structuredClone(trim));
  const closed = await heap();
  const mib = (n: number) => +(n / 1048576).toFixed(1);
  return { chats, rows, gc: !!global.gc, retainedMiB: mib(loaded - start), releasedMiB: mib(loaded - closed) };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.includes('--retention')) console.log(JSON.stringify(await measureWireRetention()));
  else if (process.argv.includes('--btw')) (await import('./fixtures/side-answer-bench')).benchSideAnswers();
  else if (process.argv.includes('--turn-index')) (await import('./fixtures/turn-index-bench')).benchTurnIndex();
  else await conversations();
}

async function conversations() {
  for (const count of [100, 1000, 5000]) for (const mode of ['off', 'meta', 'raw'] as const) {
    for (const sample of await measureConversation(count, mode)) console.log(JSON.stringify(sample));
  }
  for (const sample of await measureConversation(100, 'raw', 14, 2000)) console.log(JSON.stringify(sample));
  for (const sample of await measureConversation(1, 'raw', 5, 0, 950_000)) console.log(JSON.stringify(sample));
}
