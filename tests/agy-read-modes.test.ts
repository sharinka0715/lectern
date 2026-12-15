// An Antigravity CLI conversation reads the same however it is read (docs: "读取方式等价"): at once, in live chunks
// as agy appends to its transcript (lines split anywhere, one longer than a live read), with reads whose answers are
// lost on the way (a dropped SSH connection: the command ran, nothing came back), and from its end with older pages
// above, through AgyBackend's own windows, line index and older pages. The same messages, activity (shells, schedules,
// subagents), goal and task list. Every agy transcript among the fixtures (tests/fixtures/agy/, real agy against the
// fake gateway). Also a subagent's conversation: its long fields come back from its database, live and in its older pages.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgyBackend } from '../src/agy/backend';
import { TAIL_BYTES } from '../src/agy/read';
import { repairSlices, type HistoryCursor } from '../src/backend/transcript-pages';
import { Transport } from '../src/backend/transport';
import { MessageDisplay } from '../src/core/message-display';
import { compactReceipt } from '../src/core/turn-progress';
import type { CompactReceipt, Workspace } from '../src/shared/types';

const skip = process.platform === 'win32' ? 'POSIX shell' : false;
const conversation = '5e1f0c2a-7d3b-4c8e-9a10-000000000001';
const fixtures = readdirSync(new URL('./fixtures/agy/', import.meta.url)).filter(name => name.endsWith('.transcript.jsonl')).sort();
/** A fixture's bytes as agy writes them: two were rewritten with a space after each colon, which agy never writes (and
 * its line index, AGY_INDEX_AWK, reads it as written). */
const fixture = (name: string) => {
  const text = readFileSync(new URL(`./fixtures/agy/${name}`, import.meta.url), 'utf8');
  return Buffer.from(text.split('\n').map(line => line.startsWith('{"step_index": ') ? JSON.stringify(JSON.parse(line)) : line).join('\n'));
};

/** An AgyBackend reading `root`'s agy (the HOME it runs with: the caller's process.env.HOME) with no tmux, and where
 * `conversation`'s transcript is (written by the caller). */
function setup(root: string, transportFor: (transport: Transport) => Transport = transport => transport) {
  const logs = (id: string) => join(root, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs');
  mkdirSync(logs(conversation), { recursive: true });
  const transport = new Transport(undefined, {});
  const backend = new AgyBackend(transportFor(transport), () => 'true');
  const workspace: Workspace = { id: 'modes', name: 'modes', kind: 'local', cwd: root, agent: 'agy' };
  return { root, logs, transcript: join(logs(conversation), 'transcript.jsonl'), transport, backend, workspace };
}
type Setup = ReturnType<typeof setup>;
/** The compactions each reader read (the receipt under the compaction's row, turn-progress.ts: what started it, how
 * long it took, its usage), by id: a revision read later replaces the record. */
const compactions = new WeakMap<MessageDisplay, Map<string, CompactReceipt>>();
function noteCompactions(display: MessageDisplay, jsonl: Buffer) {
  const seen = compactions.get(display) ?? new Map<string, CompactReceipt>();
  compactions.set(display, seen);
  for (const line of jsonl.toString('utf8').split('\n')) {
    if (!line.trim()) continue;
    const receipt = compactReceipt(JSON.parse(line));
    if (receipt) seen.set(receipt.id, receipt);
  }
}
/** What a reader shows of the conversation: its messages (without their ids, which follow the order records came in),
 * activity, goal, task list and compactions. */
function shown(display: MessageDisplay) {
  return { messages: display.getMessages().map(({ id: _id, ...message }) => message), activity: display.activity.snapshot(true),
    goal: display.goal, tasks: display.tasks.list, pending: display.pendingBackground,
    compactions: [...compactions.get(display)?.values() ?? []].sort((a, b) => a.id.localeCompare(b.id)) };
}
/** As the controller ingests a poll. */
function ingest(display: MessageDisplay, result: Awaited<ReturnType<AgyBackend['readSession']>>) {
  noteCompactions(display, result.jsonl);
  display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
}

/** A read whose answer was lost (the connection dropped) is read again, as the controller does on its next poll. */
async function retried<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await read(); } catch (error) { if (attempt > 3 || !/connection/i.test(String(error))) throw error; }
  }
}
/** Read at once: the whole file in one poll. */
async function atOnce(env: Setup, data: Buffer) {
  env.backend.resetRead(env.workspace.id, conversation);
  writeFileSync(env.transcript, data);
  const display = new MessageDisplay(conversation), result = await env.backend.readSession(env.workspace, conversation);
  assert.deepEqual([result.olderCursor, result.hasMore], [undefined, false], 'one poll reads it all');
  ingest(display, result);
  return shown(display);
}
/** Polled while agy appends `step` bytes a time (lines split anywhere), and once more at the end. */
async function live(env: Setup, data: Buffer, step: number) {
  env.backend.resetRead(env.workspace.id, conversation);
  writeFileSync(env.transcript, '');
  const display = new MessageDisplay(conversation);
  const poll = () => retried(() => env.backend.readSession(env.workspace, conversation));
  for (let at = 0; at < data.length; at += step) {
    appendFileSync(env.transcript, data.subarray(at, at + step));
    ingest(display, await poll());
  }
  for (let result = await poll(); ; result = await poll()) { ingest(display, result); if (!result.hasMore) break; }
  return shown(display);
}
/** Older pages as the controller reads them (Controller.readHistory): `requireNewTurn` (the user scrolled up), a page and
 * while it begins no new turn more of it, cut at its lines (repairSlices); otherwise (completing the first read's leading
 * turn) growing repair reads, each cut so. */
async function readHistory(env: Setup, display: MessageDisplay, older: { cursor?: HistoryCursor }, requireNewTurn: boolean) {
  let repairStep = 0, extending = false;
  for (;;) {
    const cursor = older.cursor!, size = requireNewTurn ? 0.25 : Math.min(16, 0.25 * 4 ** repairStep++);
    const page = await retried(() => env.backend.readOlderHistory(env.workspace, conversation, cursor, size));
    for (const part of !requireNewTurn || extending ? repairSlices(page, older.cursor!, conversation) : [page]) {
      const next = part.olderCursor;
      assert.ok(!next || (next.before > 0 && next.before < older.cursor!.before), 'the history cursor moves back');
      noteCompactions(display, part.jsonl);
      const complete = display.prependJsonl(part.jsonl, !!next, true, requireNewTurn, part.sourceSessionId);
      older.cursor = next;
      if (!next || complete) return;
      extending = true;
    }
  }
}
/** `data` with its line `line` longer than a first read takes (TAIL_BYTES): that read starts in it. A key agy does
 * not write, where a long line is long: agy writes the step's index, type, status and time first, then its content and
 * thinking, its tool calls last. */
function padded(data: Buffer, line: number) {
  const lines = data.toString('utf8').split('\n'), padding = `"lectern_padding":"${'x'.repeat(TAIL_BYTES + 4096)}",`;
  const at = ['"content":', '"thinking":', '"tool_calls":'].map(key => lines[line].indexOf(`,${key}`)).find(index => index > 0);
  lines[line] = at === undefined ? lines[line].replace(/\}$/, `,${padding.slice(0, -1)}}`) : `${lines[line].slice(0, at + 1)}${padding}${lines[line].slice(at + 1)}`;
  return Buffer.from(lines.join('\n'));
}
/** From its end (the first poll of a file longer than TAIL_BYTES), then older pages up to the start; and the same
 * file in one page (read at once). */
async function fromEnd(env: Setup, data: Buffer) {
  env.backend.resetRead(env.workspace.id, conversation);
  writeFileSync(env.transcript, data);
  const display = new MessageDisplay(conversation), first = await retried(() => env.backend.readSession(env.workspace, conversation));
  assert.ok(first.olderCursor, 'the first read starts after the start');
  ingest(display, first);
  // The first read's leading turn completed at once, then pages above it as the user scrolls up.
  const older = { cursor: first.olderCursor };
  if (!display.answeredHistoryHead) await readHistory(env, display, older, false);
  while (older.cursor) await readHistory(env, display, older, true);
  const { size, ino } = statSync(env.transcript), whole = new MessageDisplay(conversation);
  const all = await retried(() => env.backend.readOlderHistory(env.workspace, conversation, { before: size, inode: String(ino), size }, 16));
  assert.equal(all.olderCursor, undefined);
  noteCompactions(whole, all.jsonl);
  whole.ingestJsonl(all.jsonl, true, false);
  return { paged: shown(display), whole: shown(whole) };
}
/** Every seventh poll and older page runs on the target and its answer never comes back (an SSH connection dropped). */
function lossy(transport: Transport): Transport {
  let calls = 0;
  return new Proxy(transport, { get: (target, key) => key === 'run' ? async (...args: Parameters<Transport['run']>) => {
    const result = await target.run(...args);
    if (/^agy\.(poll|older)$/.test(args[2]?.tag ?? '') && ++calls % 7 === 0) throw new Error('Connection to the host lost (simulated)');
    return result;
  } : Reflect.get(target, key) });
}

/** A HOME of its own for `run` (process.env.HOME meanwhile). */
async function withHome(run: (root: string) => Promise<void>) {
  const root = mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-agy-modes-')), saved = process.env.HOME;
  process.env.HOME = root;
  try { await run(root); } finally {
    if (saved === undefined) delete process.env.HOME; else process.env.HOME = saved;
    rmSync(root, { recursive: true, force: true });
  }
}

// Many reads (some 1,760 target commands, most from the end and older pages over a line longer than TAIL_BYTES): 40–56 s
// on the Linux runner, 53–68 s on the macOS one, where such reads go through Perl; 330–430 s there with its awk and tail,
// which read a byte at a time (docs/agy.md「macOS 目标机上的读取速度」, scripts/probe-agy-read-speed.ts).
test('agy read modes: at once, in live chunks, with answers lost, and from the end with older pages, the same (AgyBackend)', { skip, timeout: 600000 }, () => withHome(async root => {
  for (const name of fixtures) {
    const data = fixture(name), env = setup(root), lost = setup(root, lossy);
    try {
      const whole = await atOnce(env, data);
      assert.ok(whole.messages.length > 0, `${name}: something to read`);
      // A typed /compact, then its checkpoint: the user's (the first read and older pages cut between them too).
      if (name === 'compact.transcript.jsonl') assert.deepEqual(whole.compactions.map(item => item.trigger), ['manual']);
      assert.deepEqual(await live(env, data, 1499), whole, `${name}: live, 1499 bytes a time`);
      assert.deepEqual(await live(lost, data, 997), whole, `${name}: live, 997 bytes a time, some answers lost`);
      const count = data.toString('utf8').split('\n').filter(Boolean).length;
      // A dozen places at most where the first read starts, the last line's included.
      for (const line of new Set(Array.from({ length: 12 }, (_, at) => Math.round(at * (count - 1) / 11)))) {
        const long = padded(data, line), { paged, whole: all } = await fromEnd(line % 2 ? lost : env, long);
        assert.deepEqual(paged, all, `${name}: from the end, the first read starting in line ${line}`);
        // A line longer than a live read (LIVE_BYTES): read in parts, as agy appends it.
        if (line === Math.round(5 * (count - 1) / 11)) assert.deepEqual(await live(env, long, 1_500_001), all, `${name}: live, line ${line} longer than a read`);
      }
    } finally {
      for (const item of [env, lost]) await item.transport.dispose();
    }
  }
}));

// A cursor gone stale (another file under the path) reads the file's end again, as a first read: with the index of the
// lines before it, which places its lines (it used to come without: its first lines had no parents, its tool results
// answered no call).
test('agy read modes: a transcript replaced under the path reads like a first read', { skip }, () => withHome(async root => {
  const env = setup(root);
  try {
    for (const name of ['process.transcript.jsonl', 'background.transcript.jsonl']) {
      const data = fixture(name), count = data.toString('utf8').split('\n').filter(Boolean).length;
      env.backend.resetRead(env.workspace.id, conversation);
      writeFileSync(env.transcript, fixture('basic.transcript.jsonl'));
      await env.backend.readSession(env.workspace, conversation);
      // Written beside it and moved over it: another inode.
      writeFileSync(`${env.transcript}.new`, padded(data, Math.floor(count / 2)));
      renameSync(`${env.transcript}.new`, env.transcript);
      const again = await env.backend.readSession(env.workspace, conversation);
      env.backend.resetRead(env.workspace.id, conversation);
      const fresh = await env.backend.readSession(env.workspace, conversation);
      assert.equal(again.reset, true);
      assert.ok(fresh.olderCursor, `${name}: the first read starts after the start`);
      assert.deepEqual([again.jsonl.toString('utf8'), again.olderCursor], [fresh.jsonl.toString('utf8'), fresh.olderCursor], name);
    }
  } finally { await env.transport.dispose(); }
}));

const has = (tool: string) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0;
const python = has('python3') && spawnSync('python3', ['-c', 'import sqlite3']).status === 0 && process.platform !== 'darwin';
test('agy read modes: a subagent\'s long fields come back from its database, read from its end and in its older pages', {
  skip: skip || (!python && !has('sqlite3') && 'neither sqlite3 nor Python') }, () => withHome(async root => {
  // The truncated sample (agy-truncation.test.ts) as the conversation of a subagent the session launched: its parent's
  // invoke_subagent result names it, so it is read before agy's index lists it.
  const child = 'd1806e77-480e-4f85-bc39-c89a3da8d742', launched = '96a63a3f-5d5b-4881-a41e-69937d448f45';
  const env = setup(root);
  try {
    writeFileSync(env.transcript, fixture('subagents.transcript.jsonl').toString('utf8').replaceAll(launched, child));
    mkdirSync(env.logs(child), { recursive: true });
    const transcript = join(env.logs(child), 'transcript.jsonl');
    writeFileSync(transcript, fixture('truncated.transcript.jsonl'));
    const rows = JSON.parse(fixture('truncated.steps.json').toString('utf8')) as { idx: number; m: string; p: string }[];
    const sql = ['create table steps (idx integer, step_type integer not null default 0, status integer not null default 0, metadata blob, step_payload blob, primary key (idx));',
      ...rows.map(row => `insert into steps (idx, metadata, step_payload) values (${row.idx}, x'${row.m}', ${row.p ? `x'${row.p}'` : 'null'});`)].join('\n');
    const db = join(root, '.gemini', 'antigravity-cli', 'conversations', `${child}.db`);
    mkdirSync(join(db, '..'), { recursive: true });
    if (python) execFileSync('python3', ['-c', 'import sqlite3, sys\nc = sqlite3.connect(sys.argv[1]); c.executescript(sys.stdin.read()); c.commit()', db], { input: sql });
    else execFileSync('sqlite3', [db], { input: sql });
    const reply = (jsonl: Buffer) => jsonl.toString('utf8').trim().split('\n').map(line => JSON.parse(line))
      .filter(record => record.type === 'assistant').flatMap(record => record.message.content).filter(block => block.type === 'text').map(block => block.text).join('\n');
    await env.backend.readSession(env.workspace, conversation);
    const live = await env.backend.readSubagent(env.workspace, conversation, child);
    assert.match(reply(live.jsonl), /第 A\.29 段[\s\S]*MIDDLE-SENTINEL-REPLY[\s\S]*第 B\.0 段/);
    assert.doesNotMatch(live.jsonl.toString('utf8'), /\\n<truncated \d+ bytes>/);
    const { size, ino } = statSync(transcript);
    const page = await env.backend.readSubagentOlder(env.workspace, conversation, child, { before: size, inode: String(ino), size }, 1);
    assert.match(reply(page.jsonl), /MIDDLE-SENTINEL-REPLY/);
    assert.deepEqual(page.jsonl.toString('utf8').trim().split('\n').map(line => JSON.parse(line).uuid),
      live.jsonl.toString('utf8').trim().split('\n').map(line => JSON.parse(line).uuid).filter(uuid => uuid), 'the same records');
  } finally { await env.transport.dispose(); }
}));
