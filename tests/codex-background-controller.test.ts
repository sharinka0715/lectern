// The counts the controller publishes for a Codex CLI conversation after a reply (activity card, sidebar, banner from
// one source: core/background-work.ts backgroundCounts): a background terminal (the screen's count), a background
// subagent (the listing, codex/subagents.ts), and after Codex restarted (--no-daemon: its terminals ended with it). The
// transcript is the `activity` fixture (real codex 0.177.3); the poll's screen, listing and process start are given.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import type { ReadResult } from '../src/backend';
import { Controller } from '../src/main/controller';
import type { WorkspaceStore } from '../src/main/store';
import type { SessionSnapshot, SubagentFile } from '../src/shared/types';
import { parseCodexScreen } from '../src/codex/screen';
import { fixtures, lineageOf, linesOf } from './helpers/codex-fixtures';
import { CodexTopology, translateLines } from '../src/codex/transcript';

const files = fixtures('activity'), root = files.find(file => file.meta.threadSource !== 'subagent')!, lines = linesOf(root.bytes);
const context = lineageOf(files, root).parts[0].context;
const helper = files.find(file => file.meta.agentPath === '/root/helper')!.meta.id;
const screen = (name: string) => parseCodexScreen(readFileSync(new URL(`./fixtures/codex/screens/${name}`, import.meta.url), 'utf8'));
/** The line after which the reply `text` ended (its turn's task_complete). */
const after = (text: string) => { const at = lines.findIndex(line => line.text.includes(`"last_agent_message":${JSON.stringify(text)}`)); assert.ok(at > 0, text); return at + 1; };

async function snapshotAt(count: number, poll: { screen: string; native: 'idle' | 'shell'; since: string; subagents?: SubagentFile[] }): Promise<SessionSnapshot> {
  const workspace = { id: 'codexbg', kind: 'local', cwd: '/home/user/project', agent: 'codex' };
  const records = translateLines(lines.slice(0, count), context, new CodexTopology());
  let first = true;
  const backend = {
    resetRead() {}, dispose() {}, isSshDisconnected: () => false,
    readSession: async (): Promise<ReadResult> => {
      const jsonl = Buffer.from(first ? records.map(record => JSON.stringify(record) + '\n').join('') : ''), reset = first;
      first = false;
      return { session: { id: root.meta.id, title: 'Chat', mapping: 'exact', paneId: '%5', status: 'idle' }, panePid: 42, viewport: '', screen: '',
        nativeStatus: poll.native, nativeStartedAt: Date.parse(poll.since), active: true, jsonl, reset, hasMore: false,
        ...(poll.subagents && { subagents: { revision: 1, files: poll.subagents } }),
        screenCapturedAt: '2026-12-12T12:03:04.000Z',
        cli: { kind: 'codex', read: { screen: screen(poll.screen), display: 'adapter pane' } } } as unknown as ReadResult;
    },
  };
  const controller = new Controller({ get: () => workspace } as unknown as WorkspaceStore, backend as never);
  try {
    await controller.watchSession(workspace.id, root.meta.id);
    await controller.refresh(workspace.id, root.meta.id);
    return controller.currentSnapshot!;
  } finally { await controller.dispose(); }
}

test('codex: a reply done with a background terminal running is idle with background work, counted from the screen', async () => {
  const snapshot = await snapshotAt(after('Left running.'), { screen: 'activity-ps.txt', native: 'shell', since: '2026-12-12T11:00:00Z' });
  assert.equal(snapshot.status, 'idle');
  assert.deepEqual((snapshot.activity ?? []).filter(item => item.kind === 'shell' && item.background).map(item => [item.status, item.taskId]), [['running', '44278']]);
  assert.equal(snapshot.screen, 'adapter pane');
  assert.equal(snapshot.screenCapturedAt, '2026-12-12T12:03:04.000Z', 'date the adapter frame by its poll, not by publication');
  assert.equal(snapshot.backgroundWork?.shells, 1);
  assert.equal(snapshot.background, '1 个终端仍在运行');
  assert.equal(snapshot.notice, undefined, 'no banner for terminals');
});

test('codex: a background subagent after the reply: the card, the sidebar and the banner count it', async () => {
  const running: SubagentFile = { agentId: helper, description: 'helper', isBuiltIn: false, finished: false, metaModifiedAt: '2026-12-12T11:10:23.305Z', startedAt: '2026-12-12T11:10:23.305Z' };
  const snapshot = await snapshotAt(after('Spawned it.'), { screen: 'idle-after-reply.ansi', native: 'idle', since: '2026-12-12T11:00:00Z', subagents: [running] });
  assert.equal(snapshot.status, 'idle');
  assert.deepEqual((snapshot.activity ?? []).filter(item => item.kind === 'agent').map(item => [item.title, item.status]), [['helper', 'running']]);
  assert.equal(snapshot.subagentsListed, true);
  assert.equal(snapshot.backgroundWork?.agents, 1);
  assert.equal(snapshot.notice, '本轮已结束，1 个后台代理仍在运行。');
  // Its end in the listing: none left, no banner.
  const done = await snapshotAt(after('Spawned it.'), { screen: 'idle-after-reply.ansi', native: 'idle', since: '2026-12-12T11:00:00Z',
    subagents: [{ ...running, finished: true, metaModifiedAt: '2026-12-12T11:10:26.174Z' }] });
  assert.equal(done.backgroundWork?.agents, 0);
  assert.equal(done.notice, undefined);
});

test('codex: after Codex restarted, a terminal of the earlier process no longer runs (it ended with it)', async () => {
  const snapshot = await snapshotAt(after('Left running.'), { screen: 'idle-after-reply.ansi', native: 'idle', since: '2026-12-12T12:00:00Z' });
  assert.deepEqual((snapshot.activity ?? []).filter(item => item.kind === 'shell' && item.background).map(item => item.status), ['unobserved']);
  assert.equal(snapshot.backgroundWork?.shells ?? 0, 0);
});
