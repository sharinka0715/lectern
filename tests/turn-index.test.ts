import assert from 'node:assert/strict';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import type { IndexedFile } from '../src/backend/history-index';
import { PhysicalHistoryPages } from '../src/backend/physical-history-pages';
import { TranscriptPages } from '../src/backend/transcript-pages';
import { Transport } from '../src/backend/transport';
import { decodeJsonPrefix, joinTurnScans, opening } from '../src/backend/turn-index';
import { TranscriptStore } from '../src/core/transcript-store';
import { MessageDisplay } from '../src/core/message-display';
import type { Workspace } from '../src/shared/types';

test('large turn scans keep record order across resumed files and stop at the oldest scanned boundary', () => {
  const record = (offset: number) => ({ uuid: String(offset), offset, prompt: `prompt ${offset}` });
  const compaction = { uuid: 'boundary', offset: 0 };
  const old = [record(1), ...Array(180_000).fill(record(2)), record(3)];
  const recent = [record(4), record(5)];
  const scans = [{ entries: recent }, { entries: [] }, { entries: old, compaction }];
  const joined = joinTurnScans(scans);
  assert.equal(joined.entries.length, 180_004);
  assert.deepEqual(joined.entries.slice(0, 2), [record(1), record(2)]);
  assert.deepEqual(joined.entries.slice(-3), [record(3), record(4), record(5)]);
  assert.deepEqual(joined.compaction, compaction);
  assert.equal(old.length, 180_002);
  assert.deepEqual(scans[0].entries, [record(4), record(5)]);
  const partial = { entries: recent, missing: 'parent-record' };
  assert.deepEqual(joinTurnScans([partial]), { entries: recent });
  assert.deepEqual(joinTurnScans([]), { entries: [] });
});

const SESSION = '11111111-2222-4333-8444-555555555555';
let next = 0;
const id = () => `00000000-0000-4000-8000-${String(++next).padStart(12, '0')}`;
const at = (n: number) => `2026-12-08T10:${String(n).padStart(2, '0')}:00.000Z`;
const user = (uuid: string, parentUuid: string | null, content: unknown, extra: Record<string, unknown> = {}) =>
  ({ parentUuid, isSidechain: false, type: 'user', message: { role: 'user', content }, uuid, timestamp: at(next), sessionId: SESSION, ...extra });
const reply = (uuid: string, parentUuid: string, block: Record<string, unknown>) =>
  ({ parentUuid, isSidechain: false, type: 'assistant', message: { id: 'msg-' + uuid, role: 'assistant', content: [block] }, uuid, timestamp: at(next), sessionId: SESSION });
const queued = (uuid: string, parentUuid: string, attachment: Record<string, unknown>) =>
  ({ parentUuid, isSidechain: false, type: 'attachment', attachment: { type: 'queued_command', ...attachment }, uuid, timestamp: at(next), sessionId: SESSION });

/** A conversation with every kind of record the index must tell apart; `tip` is its newest record. */
function conversation() {
  const r: Record<string, unknown>[] = [];
  const add = (record: Record<string, unknown>) => { r.push(record); return record.uuid as string; };
  // Its first record names a parent in an earlier, resumed segment.
  const earlier = id();
  const u1 = add(user(id(), earlier, 'First "prompt"\nwith a second line'));
  const think = add(reply(id(), u1, { type: 'thinking', thinking: 'hmm', signature: 'x' }));
  const a1 = add(reply(id(), think, { type: 'text', text: '**Answer** one' }));
  const c1 = add(user(id(), a1, '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>opus</command-args>'));
  const o1 = add(user(id(), c1, '<local-command-stdout>Set model to opus</local-command-stdout>'));
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(6000) } };
  const u2 = add(user(id(), o1, [image, { type: 'text', text: '第二个问题：看看这张图' }]));
  const call = add(reply(id(), u2, { type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: '/tmp/a' } }));
  const result = add(user(id(), call, [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'file body' }]));
  const a2 = add(reply(id(), result, { type: 'text', text: 'Reply with \\ backslash, é and a tab\there' }));
  // A skill's command, answered: its body (a companion, longer than a head) is no prompt of its own.
  const skill = add(user(id(), a2, '<command-message>review</command-message>\n<command-name>/review</command-name>'));
  const body = add(user(id(), skill, [{ type: 'text', text: 'Skill body ' + 'w'.repeat(6000) }], { isMeta: true, turnCompanion: true }));
  const a2b = add(reply(id(), body, { type: 'text', text: 'Reviewed' }));
  const meta = add(user(id(), a2b, 'meta note', { isMeta: true }));
  const dropped = add(user(id(), meta, 'An abandoned branch'));
  add(reply(id(), dropped, { type: 'text', text: 'Abandoned answer' }));
  const kept = add(user(id(), meta, 'Kept branch 😀 ' + 'x'.repeat(300)));
  const a3 = add(reply(id(), kept, { type: 'text', text: 'Kept answer' }));
  const boundary = add({ parentUuid: null, logicalParentUuid: a3, isSidechain: false, type: 'system', subtype: 'compact_boundary', uuid: id(), timestamp: at(next), sessionId: SESSION });
  const summary = add(user(id(), boundary, 'Summary: ' + 'y'.repeat(6000), { isCompactSummary: true, isVisibleInTranscriptOnly: true }));
  // /compact's own echo, written after the boundary (2.1.340): no turn, the model did not answer it.
  const caveat = add(user(id(), summary, 'Caveat: The messages below were generated by the user while running local commands.', { isMeta: true }));
  const compact = add(user(id(), caveat, '<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args></command-args>'));
  const compacted = add(user(id(), compact, '<local-command-stdout>Compacted</local-command-stdout>'));
  const q1 = add(queued(id(), compacted, { prompt: 'A queued question', commandMode: 'prompt', humanTurn: true, origin: { kind: 'human' } }));
  const n1 = add(queued(id(), q1, { prompt: '<task-notification>done ' + 'z'.repeat(6000) + '</task-notification>', commandMode: 'task-notification', origin: { kind: 'task-notification' } }));
  const peer = add(user(id(), n1, 'From another session', { origin: { kind: 'peer', name: 'other' } }));
  const u4 = add(user(id(), peer, 'After the compaction'));
  const a4 = add(reply(id(), u4, { type: 'text', text: 'An answer' }));
  // A command with its output, then the model's answer (as /goal): a turn, whatever comes between.
  const goal = add(user(id(), a4, '<command-name>/goal</command-name>\n<command-message>goal</command-message>\n<command-args>finish it</command-args>'));
  const goalOut = add(user(id(), goal, '<local-command-stdout>Goal set</local-command-stdout>'));
  const tip = add(reply(id(), goalOut, { type: 'text', text: 'Last answer' }));
  return { records: r, tip, earlier, ids: { u1, c1, u2, skill, kept, a3, boundary, summary, compact, q1, u4, goal } };
}

async function scanned(records: Record<string, unknown>[], tip: string, before?: (bytes: number) => number) {
  const dir = await mkdtemp(join(tmpdir(), 'lectern-turn-index-'));
  const file = join(dir, SESSION + '.jsonl');
  const text = records.map(record => JSON.stringify(record)).join('\n') + '\n';
  await writeFile(file, text);
  const { ino, size } = await stat(file);
  const transport = new Transport();
  const workspace: Workspace = { id: 'w', name: 'w', kind: 'local', cwd: dir };
  try {
    const pages = new TranscriptPages(transport, workspace, SESSION, [file]);
    return { text, ...await pages.turnIndex({ before: before ? before(size) : size, size, inode: String(ino) }, tip) };
  } finally {
    await transport.dispose();
    await rm(dir, { recursive: true, force: true });
  }
}

test('the index walks the selected branch back from the tip: prompts, commands and queued prompts, their replies and times', { skip: process.platform === 'win32' }, async () => {
  const { records, tip, earlier, ids } = conversation();
  // From the last reply before the compaction: everything up to the start of the file.
  const { text, entries, missing } = await scanned(records, ids.a3);
  assert.deepEqual(entries.map(entry => entry.uuid), [ids.u1, ids.u2, ids.skill, ids.kept],
    'not the abandoned branch, meta, results, a skill\'s body, nor /model, which the model did not answer');
  assert.equal(missing, earlier, 'the walk left the file for an earlier segment');
  // From the tip: back to the compaction only (the rail goes no further), not to the turns before it.
  const after = await scanned(records, tip);
  assert.deepEqual(after.entries.map(entry => entry.uuid), [ids.q1, ids.u4, ids.goal], 'not the summary, /compact\'s echo, notices or peers, nor the turns before the compaction');
  assert.equal(after.missing, undefined, 'the compaction ends the walk, not the file');
  const boundaryRecord = records.find(r => r.uuid === ids.boundary)!;
  assert.deepEqual(after.compaction, { uuid: ids.boundary, offset: Buffer.from(text).indexOf(JSON.stringify(boundaryRecord)), timestamp: boundaryRecord.timestamp },
    'where it stopped: there is more before it');
  assert.equal((await scanned(records, ids.a3)).compaction, undefined, 'back to the start: no compaction');
  const byUuid = new Map([...entries, ...after.entries].map(entry => [entry.uuid, entry]));
  assert.equal(byUuid.get(ids.u1)?.prompt, 'First "prompt" with a second line');
  assert.equal(byUuid.get(ids.u1)?.reply, 'Answer one');
  assert.equal(byUuid.get(ids.u2)?.prompt, '第二个问题：看看这张图', 'the text after an image, from a record longer than its head');
  assert.equal(byUuid.get(ids.u2)?.reply, 'Reply with \\ backslash, é and a tab here');
  assert.equal(byUuid.get(ids.kept)?.prompt.startsWith('Kept branch 😀 xxx'), true);
  assert.equal(byUuid.get(ids.kept)?.reply, 'Kept answer');
  assert.equal(byUuid.get(ids.q1)?.prompt, 'A queued question');
  assert.equal(byUuid.get(ids.u4)?.reply, 'An answer');
  assert.equal(byUuid.get(ids.goal)?.prompt, '/goal finish it');
  assert.equal(byUuid.get(ids.goal)?.reply, 'Last answer', 'past the output, which is no turn');
  assert.equal(byUuid.get(ids.skill)?.prompt, '/review');
  assert.equal(byUuid.get(ids.skill)?.reply, 'Reviewed');
  for (const entry of byUuid.values()) {
    assert.equal(Buffer.from(text).subarray(entry.offset).toString().startsWith(JSON.stringify(records.find(r => r.uuid === entry.uuid))), true, 'offset of its record');
    assert.match(entry.timestamp ?? '', /^2026-12-08T/);
  }
});

test('only the bytes before the cursor are read, and an unknown tip lists nothing', { skip: process.platform === 'win32' }, async () => {
  const { records, ids } = conversation();
  const cut = JSON.stringify(records.slice(0, records.findIndex(r => r.uuid === ids.q1)).map(r => JSON.stringify(r)).join('\n') + '\n');
  const within = await scanned(records, ids.kept, () => Buffer.byteLength(JSON.parse(cut)));
  assert.deepEqual(within.entries.map(entry => entry.uuid), [ids.u1, ids.u2, ids.skill, ids.kept]);
  const unknown = await scanned(records, '99999999-0000-4000-8000-000000000000');
  assert.deepEqual([unknown.entries, unknown.missing], [[], '99999999-0000-4000-8000-000000000000']);
});

test('JSON string openings are decoded as far as the bytes reach', () => {
  assert.equal(decodeJsonPrefix('a\\"b\\\\c\\nd\\u00e9\\ud83d\\ude00"rest'), 'a"b\\c\ndé😀');
  assert.equal(decodeJsonPrefix('cut mid escape \\u00'), 'cut mid escape ');
  assert.equal(decodeJsonPrefix('cut \\'), 'cut ');
  assert.equal(decodeJsonPrefix('cut mid character �'), 'cut mid character ');
  assert.equal(decodeJsonPrefix('lone half \\ud83d'), 'lone half ');
  assert.equal(opening('## Heading\n\n**bold**   `code`'), 'Heading bold code');
  assert.equal(opening('x'.repeat(300)).length, 241, '240 characters and an ellipsis');
});

test('the branch reaches back to its first unread record', () => {
  const { records, ids } = conversation();
  const store = new TranscriptStore(SESSION);
  const from = records.findIndex(r => r.uuid === ids.kept);
  store.append(records.slice(from, records.findIndex(r => r.uuid === ids.boundary)) as never);
  assert.equal(store.unreadAncestor(), records.find(r => r.uuid === ids.kept)!.parentUuid, 'the meta record before the kept prompt');
  const summary = new TranscriptStore(SESSION);
  summary.append(records.slice(records.findIndex(r => r.uuid === ids.summary)) as never);
  assert.equal(summary.unreadAncestor(), ids.boundary, 'the compaction itself is not read yet');
  const compacted = new TranscriptStore(SESSION);
  compacted.append(records.slice(records.findIndex(r => r.uuid === ids.boundary)) as never);
  assert.equal(compacted.unreadAncestor(), undefined, 'none while the loaded history starts at a compaction');
  // Older pages read past the compaction: from the oldest loaded record before it, on to the one before that.
  const past = new TranscriptStore(SESSION, true, true);
  past.append(records.slice(from) as never);
  assert.equal(past.unreadAncestor(), records.find(r => r.uuid === ids.kept)!.parentUuid, 'across the compaction loaded');
});

/** A file as the history index records it: its stamp is what the target's stat prints (transcript-pages.ts). */
function indexed(id: string, path: string) {
  const out = execFileSync('stat', process.platform === 'darwin' || process.platform.endsWith('bsd')
    ? ['-Lf', '%i %z %.9Fm %.9Fc', path] : ['-Lc', '%i %s %y %z', path]).toString().trim();
  const [inode, size, ...rest] = out.split(' ');
  return { id, path, inode, size: Number(size), stamp: [inode, size, rest.join(' ')].join('|') } as unknown as IndexedFile;
}

test('a conversation resumed into a new file is indexed across both, in logical offsets', { skip: process.platform === 'win32' }, async () => {
  const OLD = '99999999-2222-4333-8444-555555555555';
  const dir = await mkdtemp(join(tmpdir(), 'lectern-turn-index-physical-'));
  const transport = new Transport();
  try {
    // The earlier file: two turns of the earlier session; the new one goes on from its last reply.
    const old = [user(id(), null, 'Old one'), reply(id(), '', { type: 'text', text: 'Old reply' })].map(r => ({ ...r, sessionId: OLD }));
    (old[1] as { parentUuid: string }).parentUuid = old[0].uuid as string;
    const olderTurn = user(id(), old[1].uuid as string, 'Old two', { sessionId: OLD });
    old.push(olderTurn);
    const recent = user(id(), olderTurn.uuid as string, 'New one');
    const answer = reply(id(), recent.uuid as string, { type: 'text', text: 'New reply' });
    const loaded = user(id(), answer.uuid as string, 'New two, already loaded');
    const lines = (records: Record<string, unknown>[]) => records.map(r => JSON.stringify(r)).join('\n') + '\n';
    const [oldPath, newPath] = [join(dir, OLD + '.jsonl'), join(dir, SESSION + '.jsonl')];
    await writeFile(oldPath, lines(old));
    await writeFile(newPath, lines([recent, answer, loaded]));
    const [first, tip] = [indexed(OLD, oldPath), indexed(SESSION, newPath)];
    const layout = new PhysicalHistoryPages({ id: SESSION, file: tip, previous: [{ file: first, end: first.size }] });
    const loadedAt = Buffer.byteLength(lines([recent, answer]));
    const { entries, compaction } = await layout.turnIndex(transport, { id: 'w', name: 'w', kind: 'local', cwd: dir },
      { layout: layout.key, before: first.size + loadedAt, inode: tip.inode, size: tip.size }, answer.uuid as string);
    assert.equal(compaction, undefined);
    assert.deepEqual(entries.map(entry => [entry.prompt, entry.offset]),
      [['Old one', 0], ['Old two', Buffer.byteLength(lines(old.slice(0, 2)))], ['New one', first.size]]);
    assert.equal(entries[0].reply, 'Old reply');
    assert.equal(entries[2].reply, 'New reply');
  } finally {
    await transport.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('the index lists the prompts the conversation shows once all of it is read, no more (commands the model answered only)', { skip: process.platform === 'win32' }, async () => {
  const { records, tip, ids } = conversation();
  const display = new MessageDisplay(SESSION);
  display.ingestJsonl(records.map(record => JSON.stringify(record)).join('\n') + '\n', true, false);
  const shown = display.getMessages().filter(message => message.role === 'user').map(message => message.recordUuid);
  const before = await scanned(records, ids.a3), after = await scanned(records, tip);
  assert.deepEqual([...before.entries, ...after.entries].map(entry => entry.uuid), shown);
});

test('resumed into a new file after a compaction in the earlier one: the walk stops at it, in logical offsets', { skip: process.platform === 'win32' }, async () => {
  const OLD = '88888888-2222-4333-8444-555555555555';
  const dir = await mkdtemp(join(tmpdir(), 'lectern-turn-index-compacted-'));
  const transport = new Transport();
  try {
    const u0 = user(id(), null, 'Before the compaction', { sessionId: OLD }), a0 = reply(id(), u0.uuid as string, { type: 'text', text: 'Old' });
    const boundary = { parentUuid: null, logicalParentUuid: a0.uuid, isSidechain: false, type: 'system', subtype: 'compact_boundary', uuid: id(), timestamp: at(next), sessionId: OLD };
    const summary = user(id(), boundary.uuid, 'Summary', { isCompactSummary: true, isVisibleInTranscriptOnly: true, sessionId: OLD });
    const u1 = user(id(), summary.uuid as string, 'After it', { sessionId: OLD }), a1 = { ...reply(id(), u1.uuid as string, { type: 'text', text: 'Answer' }), sessionId: OLD };
    const recent = user(id(), a1.uuid as string, 'New one'), answer = reply(id(), recent.uuid as string, { type: 'text', text: 'New reply' });
    const lines = (records: Record<string, unknown>[]) => records.map(r => JSON.stringify(r)).join('\n') + '\n';
    const [oldPath, newPath] = [join(dir, OLD + '.jsonl'), join(dir, SESSION + '.jsonl')];
    await writeFile(oldPath, lines([u0, a0, boundary, summary, u1, a1]));
    await writeFile(newPath, lines([recent, answer]));
    const [first, tip] = [indexed(OLD, oldPath), indexed(SESSION, newPath)];
    const layout = new PhysicalHistoryPages({ id: SESSION, file: tip, previous: [{ file: first, end: first.size }] });
    const scan = await layout.turnIndex(transport, { id: 'w', name: 'w', kind: 'local', cwd: dir },
      { layout: layout.key, before: first.size + Buffer.byteLength(lines([recent])), inode: tip.inode, size: tip.size }, recent.uuid as string);
    assert.deepEqual(scan.entries.map(entry => entry.prompt), ['After it', 'New one'], 'not the turn before the compaction');
    assert.deepEqual(scan.compaction, { uuid: boundary.uuid, offset: Buffer.byteLength(lines([u0, a0])), timestamp: boundary.timestamp });
  } finally {
    await transport.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
