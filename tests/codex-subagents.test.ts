// A Codex CLI conversation's subagents as the target lists them (src/codex/subagents.ts: one POSIX sh command, the
// state database or the rollouts' first lines, each subagent's last turn event), their states for the subagent listing,
// and /ps as the screen shows it (src/codex/terminals.ts). The rollouts are the `activity` fixture's (real codex
// 0.177.3); the database holds what Codex 0.177.3 wrote for them (thread_spawn_edges, threads; sandbox-probed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { codexSubagentFile, codexSubagentsScript, parseCodexStops, parseCodexSubagents, type CodexSubagentRow } from '../src/codex/subagents';
import { parsePsView, psCommand, psEntry, textOutput } from '../src/codex/terminals';
import { metaState } from '../src/core/subagent-status';
import { rolloutOf } from '../src/codex/lineage';
import { CodexActivity, type CodexPaneAccess } from '../src/codex/activity-backend';
import { Transport } from '../src/backend/transport';

const FIXTURE = path.join(import.meta.dirname, 'fixtures/codex/transcripts/activity');
const SCREENS = path.join(import.meta.dirname, 'fixtures/codex/screens');
const files = readdirSync(FIXTURE).filter(name => name.endsWith('.jsonl')).sort().map(name => {
  const text = readFileSync(path.join(FIXTURE, name), 'utf8');
  return { name, text, ...rolloutOf(name, text.slice(0, text.indexOf('\n')))! };
});
const parent = files.find(file => file.meta.threadSource !== 'subagent')!, children = files.filter(file => file.meta.threadSource === 'subagent');
const python = (() => { try { execFileSync('python3', ['-c', 'import sqlite3'], { stdio: 'ignore' }); return true; } catch { return false; } })();

function codexHome(database: boolean) {
  const root = mkdtempSync('/tmp/lcxs-'), home = path.join(root, 'ch'), day = path.join(home, 'sessions/2026/12/12');
  mkdirSync(day, { recursive: true });
  for (const file of files) writeFileSync(path.join(day, file.name), file.text);
  if (database) {
    const rows = children.map(file => [file.meta.id, file.meta.parentThread, file.meta.agentPath ?? null, file.meta.agentNickname ?? null, 'gpt-fake-code', Date.parse(file.meta.timestamp!), path.join(day, file.name)]);
    execFileSync('python3', ['-c', `import sqlite3, sys, json
c = sqlite3.connect(sys.argv[1])
c.execute('create table thread_spawn_edges (parent_thread_id text not null, child_thread_id text not null primary key, status text not null)')
c.execute('create table threads (id text primary key, rollout_path text, agent_path text, agent_nickname text, agent_role text, model text, reasoning_effort text, created_at_ms integer)')
for id, parent, path, nick, model, created, file in json.loads(sys.argv[2]):
    c.execute('insert into thread_spawn_edges values (?, ?, ?)', (parent, id, 'open'))
    c.execute('insert into threads values (?, ?, ?, ?, null, ?, ?, ?)', (id, file, path, nick, model, 'medium', created))
c.commit()`, path.join(home, 'state_5.sqlite'), JSON.stringify(rows)]);
  }
  return { root, home };
}
const list = (home: string, after?: string) => parseCodexSubagents(execFileSync('sh', ['-c', codexSubagentsScript([parent.meta.id], after)], { env: { ...process.env, CODEX_HOME: home, CODEX_SQLITE_HOME: '' } }).toString(), [parent.meta.id]);
const shape = (rows: CodexSubagentRow[]) => rows.map(row => [row.path, row.last?.kind, row.parent === parent.meta.id, !!row.file]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
const expected = [['/root/helper', 'complete', true, true], ['/root/quick', 'complete', true, true], ['/root/victim', 'aborted', true, true]];

test('codex subagents: listed from the state database, each with its rollout’s last turn event', { skip: (!python || process.platform === 'win32') && 'needs python3 sqlite3 (POSIX)' }, () => {
  const { root, home } = codexHome(true);
  try {
    const rows = list(home);
    assert.deepEqual(shape(rows), expected);
    assert.ok(rows.every(row => row.model === 'gpt-fake-code' && row.createdAt && row.started));
    assert.deepEqual(rows.map(row => row.id), [...rows].sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '')).map(row => row.id), 'newest first');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('codex subagents: without the database, from the rollouts named after the conversation’s', { skip: process.platform === 'win32' && 'POSIX only' }, () => {
  const { root, home } = codexHome(false);
  try {
    assert.deepEqual(shape(list(home, parent.name)), expected);
    // Named before the conversation: not its subagents (a scan starts at its rollout).
    assert.deepEqual(list(home, 'rollout-2026-12-13T00-00-00-x.jsonl'), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('codex subagents: their states (done, stopped while this process ran, interrupted by an earlier one, running, resumed)', () => {
  const row = (last: CodexSubagentRow['last'], extra: Partial<CodexSubagentRow> = {}): CodexSubagentRow =>
    ({ root: 'r', parent: 'r', id: '01a26950-0000-7000-8000-0000000000cc', path: '/root/helper', createdAt: '2026-12-12T09:00:00.000Z', started: '2026-12-12T09:00:00.100Z', ...(last && { last }), ...extra });
  const state = (file: ReturnType<typeof codexSubagentFile>, live: boolean, since?: number) => metaState(file, undefined, { live: live ? 'alive' : 'gone', since });
  const at = (iso: string) => Date.parse(iso);
  const done = codexSubagentFile(row({ kind: 'complete', at: '2026-12-12T09:01:00.000Z' }), { live: true, processStart: at('2026-12-12T08:00:00Z') });
  assert.deepEqual([done.description, done.finished, state(done, true)], ['helper', true, 'completed']);
  const stopped = codexSubagentFile(row({ kind: 'aborted', at: '2026-12-12T09:01:00.000Z' }), { live: true, processStart: at('2026-12-12T08:00:00Z') });
  assert.deepEqual([stopped.interruptedAt, state(stopped, true, at('2026-12-12T08:00:00Z'))], ['2026-12-12T09:01:00.000Z', 'stopped']);
  // Aborted when the session's process ended (Codex quits with --no-daemon): interrupted, now and after a resume.
  const cut = codexSubagentFile(row({ kind: 'aborted', at: '2026-12-12T09:01:00.000Z' }), { live: true, processStart: at('2026-12-12T10:00:00Z') });
  assert.deepEqual([cut.interruptedAt, state(cut, true, at('2026-12-12T10:00:00Z')), state(codexSubagentFile(row({ kind: 'aborted', at: '2026-12-12T09:01:00.000Z' }), { live: false }), false)],
    [undefined, 'interrupted', 'interrupted']);
  const running = codexSubagentFile(row({ kind: 'started', at: '2026-12-12T09:00:00.100Z' }), { live: true, processStart: at('2026-12-12T08:00:00Z') });
  assert.deepEqual([running.finished, state(running, true, at('2026-12-12T08:00:00Z')), state(running, false)], [false, 'running', 'interrupted']);
  // A later turn (followup_task): a resumed run.
  const resumed = codexSubagentFile(row({ kind: 'started', at: '2026-12-12T09:05:00.000Z' }, { started: '2026-12-12T09:05:00.000Z' }), { live: true, processStart: at('2026-12-12T08:00:00Z') });
  assert.equal(resumed.revivedAt, '2026-12-12T09:05:00.000Z');
  // Function tools' subagents have no path: their nickname names them; a subagent's own is under it.
  const nested = codexSubagentFile(row(undefined, { path: undefined, nickname: 'Feynman', parent: '01a26950-0000-7000-8000-0000000000dd' }), { live: true });
  assert.deepEqual([nested.description, nested.parentAgentId], ['Feynman', '01a26950-0000-7000-8000-0000000000dd']);
});

test('codex subagents: interrupt_agent\'s stops, read from the conversation\'s rollout as it grows; stopped after the session closed too', { skip: process.platform === 'win32' && 'POSIX only' }, () => {
  const { root, home } = codexHome(false);
  try {
    const file = path.join(home, 'sessions/2026/12/12', parent.name), victim = children.find(child => child.meta.agentPath === '/root/victim')!.meta.id;
    const run = (scan: { file: string; inode?: string; from: number }) => execFileSync('sh', ['-c', codexSubagentsScript([parent.meta.id], parent.name, scan)], { env: { ...process.env, CODEX_HOME: home, CODEX_SQLITE_HOME: '' } }).toString();
    // The whole file: the stop of /root/victim (interrupt_agent's SubAgentActivity "interrupted"), the listing as before.
    const first = run({ file, from: 0 }), found = parseCodexStops(first)!;
    assert.deepEqual([found.from, found.size, found.stops.map(stop => stop.agent)], [0, readFileSync(file).length, [victim]]);
    assert.deepEqual(shape(parseCodexSubagents(first, [parent.meta.id])), expected);
    // From where the last listing got to: nothing again; another file (a rewind's), or an inode it no longer is: from 0.
    assert.deepEqual(parseCodexStops(run({ file, inode: found.inode, from: found.size })), { ...found, from: found.size, stops: [] });
    assert.deepEqual(parseCodexStops(run({ file, inode: '1', from: found.size }))!.stops.length, 1);
    // The stop with the victim's abort: stopped, though the session's process is gone (it was "interrupted" before).
    const rows = parseCodexSubagents(first, [parent.meta.id]), row = rows.find(item => item.id === victim)!;
    const closed = codexSubagentFile(row, { live: false, stops: found.stops.map(stop => stop.at) });
    assert.deepEqual([metaState(closed, undefined, { live: 'gone' }), closed.interruptedAt], ['stopped', row.last!.at]);
    assert.equal(metaState(codexSubagentFile(row, { live: false }), undefined, { live: 'gone' }), 'interrupted');
    // A stop of an earlier run (before its last turn started) does not stop the later one.
    assert.equal(codexSubagentFile({ ...row, started: '2027-01-01T00:00:00.000Z', last: { kind: 'aborted', at: '2027-01-01T00:00:01.000Z' } },
      { live: false, stops: found.stops.map(stop => stop.at) }).interruptedAt, undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('codex subagents: a poll that did not ask for the listing leaves the last one (none listed, not an empty list)', { skip: process.platform === 'win32' && 'POSIX only' }, () => {
  const { root, home } = codexHome(false);
  try {
    const listing = execFileSync('sh', ['-c', codexSubagentsScript([parent.meta.id], parent.name)], { env: { ...process.env, CODEX_HOME: home, CODEX_SQLITE_HOME: '' } }).toString();
    const activity = new CodexActivity(new Transport(undefined, {}), {} as CodexPaneAccess), helper = children.find(child => child.meta.agentPath === '/root/helper')!.meta.id;
    // The poll's part after the pane: the process's age, then the listing (asked for) or nothing.
    const listed = activity.observe('k', `1797073800 01:00\0${listing}`, true, parent.meta.id);
    assert.equal(listed.subagents?.files.length, 3);
    const quiet = activity.observe('k', '1797073801 01:01\0', true, parent.meta.id);
    assert.deepEqual([quiet.subagents, quiet.nativeStartedAt !== undefined], [undefined, true]);
    assert.equal(activity.agentThread('k', '/root/helper'), helper);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('codex terminals: /ps on the screen: each command, its last lines; a task output read whole, unchanged when the same', () => {
  const entries = parsePsView(readFileSync(path.join(SCREENS, 'activity-ps.txt'), 'utf8'))!;
  assert.deepEqual(entries, [{ command: 'for i in 1 2 3 4 5 6 7 8; do echo tick-$i; sleep 1; done', cut: false, lines: ['tick-3', 'tick-4', 'tick-5'] }]);
  assert.equal(psEntry(entries, 'for i in 1 2 3 4 5 6 7 8; do echo tick-$i; sleep 1; done'), entries[0]);
  assert.equal(parsePsView('› Ask Codex to do anything'), undefined);
  assert.deepEqual(parsePsView('/ps\nBackground terminals\n\n  • No background terminals running.\n'), []);
  const long = `echo ${'x'.repeat(100)}\necho two`;
  assert.equal(psCommand(long).length, 80);
  assert.ok(psEntry([{ command: psCommand(long).slice(0, 60), cut: true, lines: [] }], long), 'cut to the pane: its start');
  const read = textOutput('a\nb\n', { limit: 65536 }, 'ended');
  assert.ok(read.found && !read.unchanged && 'bytes' in read && read.bytes.toString() === 'a\nb\n');
  assert.deepEqual(textOutput('a\nb\n', { limit: 65536, known: read.stamp }, 'ended'), { found: true, stamp: read.stamp, inode: 'codex-ended', size: 4, unchanged: true });
});
