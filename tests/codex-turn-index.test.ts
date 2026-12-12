// The turn rail's scan of a Codex CLI rollout (src/codex/turn-index.ts) and the history across rollout files
// (src/codex/lineage.ts): the turns the scan lists before the loaded part are the ones the conversation shows once it is
// all read, back to the nearest compaction, wherever the loaded part starts. Fixtures: tests/codex-transcript.test.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { quoteShell as q } from '../src/backend/transport';
import { codexLineage, fileOffset, logicalOffset, olderRead, sessionMeta, threadKind } from '../src/codex/lineage';
import { CODEX_TURN_STARTS_AWK, CodexTopology, translateLines } from '../src/codex/transcript';
import { codexTurnIndexScript, parseCodexTurnIndex } from '../src/codex/turn-index';
import { turnOpening as opening } from '../src/shared/turn-opening';
import { MessageDisplay } from '../src/core/message-display';
import { encode, fixtures, lineageOf, linesOf, project, readAll, type Fixture } from './helpers/codex-fixtures';

const skip = process.platform === 'win32' ? 'POSIX awk' : false;
const dir = mkdtempSync(join(tmpdir(), 'lectern-codex-index-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));
/** The fixture as a file on disk (the scan reads it with head and awk, as on the target). */
function onDisk(file: Fixture): string {
  const path = join(dir, file.name);
  writeFileSync(path, file.bytes);
  return path;
}
function scan(file: Fixture, before: number, context = lineageOf([file], file).parts[0].context, options: { first?: number; agentPath?: string } = {}) {
  const path = onDisk(file);
  const out = execFileSync('sh', ['-c', codexTurnIndexScript(q(path), { before, inode: String(statSync(path).ino) }, options)]).toString('utf8');
  assert.ok(out.startsWith('ok\n'), out.slice(0, 40));
  return parseCodexTurnIndex(out.slice(3), context);
}
/** The turns the whole conversation shows whose prompt record starts before `before` and after the last compaction there. */
function shownTurns(files: Fixture[], current: Fixture, before: number) {
  const records = readAll(files, current).filter(record => (record.uuid as string).startsWith(current.rollout));
  const ordinalAt = (offset: number) => Number(JSON.parse(linesOf(current.bytes).find(line => line.offset >= offset)?.text ?? '{"ordinal":1e9}').ordinal);
  const limit = before >= current.bytes.length ? Infinity : ordinalAt(before);
  const ordinal = (uuid: string) => Number(uuid.split(':')[1]);
  const compactions = records.filter(record => record.subtype === 'compact_boundary' && ordinal(record.uuid as string) < limit).map(record => ordinal(record.uuid as string));
  const floor = compactions.length ? Math.max(...compactions) : -1;
  return project(readAll(files, current), current.meta.id).filter(message => message.role === 'user' && message.recordUuid
    && ordinal(message.recordUuid) < limit && ordinal(message.recordUuid) > floor).map(message => ({ uuid: message.recordUuid, prompt: message.text }));
}

const main = fixtures('main'), root = main.find(file => !file.meta.historyBase && file.meta.threadSource !== 'subagent')!;
/** Where a read can start: after each turn's end. */
const starts = (file: Fixture) => linesOf(file.bytes).filter(line => /"type":"event_msg","payload":\{"type":"(?:task_complete|turn_aborted)"/.test(line.text))
  .map(line => line.offset + Buffer.byteLength(line.text) + 1);

test('codex turn index: the scan lists the turns the conversation shows, back to the nearest compaction, wherever the loaded part starts', { skip }, () => {
  for (const [name, pick] of [['main', () => root], ['classic', () => fixtures('classic')[0]], ['auto', () => fixtures('auto')[0]], ['modes', () => fixtures('modes')[0]]] as const) {
    const file = pick(), files = name === 'main' ? main : [file];
    for (const before of [...new Set([...starts(file), file.bytes.length])]) {
      const found = scan(file, before);
      assert.deepEqual(found.entries.map(entry => ({ uuid: entry.uuid, prompt: entry.prompt })), shownTurns(files, file, before).map(turn => ({ uuid: turn.uuid, prompt: opening(turn.prompt) })), `${name} before ${before}`);
      assert.ok(found.entries.every(entry => entry.offset < before && file.bytes[entry.offset - 1] === 10));
    }
  }
});

test('codex turn index: a compaction stops the scan; steers, `!` commands and a /goal are turns, injected text is not', { skip }, () => {
  const whole = scan(root, root.bytes.length);
  assert.deepEqual(whole.entries.map(entry => entry.prompt), ['again cx:think', 'to be rewound cx:think']);
  assert.ok(whole.compaction && whole.compaction.uuid.startsWith(`${root.rollout}:`) && whole.compaction.uuid.endsWith(':0'));
  const before = scan(root, whole.compaction!.offset);
  assert.deepEqual(before.entries.map(entry => entry.prompt).slice(5, 10), ['rest cx:sleep', '! echo user-shell-ok', 'slow cx:steer', 'also check the docs', 'long cx:stop']);
  assert.equal(before.compaction, undefined);
  assert.equal(before.entries.find(entry => entry.prompt === 'hello cx:think')?.reply, 'Hello! I thought about it first.');
  assert.equal(before.entries.find(entry => entry.prompt === 'do it cx:multi')?.reply, 'Done. The last command said: t_code":3,"original_token_count":8,"output":"first line\\nsecond line, edited\\n"}');
  const modes = fixtures('modes')[0];
  assert.deepEqual(scan(modes, modes.bytes.length).entries.map(entry => entry.prompt), ['ask cx:ask', '/goal finish the fake task cx:goal']);
});

test("codex turn index: a subagent's file is scanned from its own history", { skip }, () => {
  const child = main.find(file => file.meta.threadSource === 'subagent')!, context = { ...lineageOf(main, child).parts[0].context, sessionId: root.meta.id };
  // Its copy of the parent's history (below subagent_history_start_ordinal) gives nothing; its task from the parent is its turn,
  // as its column shows it.
  const found = scan(child, child.bytes.length, context, { first: child.meta.subagentStart, agentPath: child.meta.agentPath });
  assert.deepEqual(found.entries.map(entry => entry.prompt), ['Do the child task. cx:agent']);
  const display = new MessageDisplay(root.meta.id, child.meta.id);
  display.ingestJsonl(encode(translateLines(linesOf(child.bytes), context, new CodexTopology())), true, false);
  assert.deepEqual(found.entries.map(entry => entry.uuid), display.getMessages().filter(message => message.role === 'user').map(message => message.recordUuid));
});

test('codex lineage: older reads go back through the files a rewind and a fork continue; offsets across them', () => {
  const fork = main.find(file => file.meta.forkedFrom && file.meta.threadSource !== 'subagent')!, rewound = main.find(file => file.name.includes('_'))!;
  const { lineage } = lineageOf(main, fork);
  assert.deepEqual(olderRead(lineage, { rollout: fork.rollout, before: 500 }), { rollout: fork.rollout, before: 500 });
  assert.deepEqual(olderRead(lineage, { rollout: fork.rollout, before: 0 }), { rollout: rewound.rollout, before: fork.meta.historyBase!.endByte });
  assert.deepEqual(olderRead(lineage, { rollout: rewound.rollout, before: 0 }), { rollout: root.rollout, before: rewound.meta.historyBase!.endByte });
  assert.deepEqual(olderRead(lineage, { rollout: root.rollout, before: root.bytes.length }), { rollout: root.rollout, before: rewound.meta.historyBase!.endByte }, 'never past the part kept');
  assert.equal(olderRead(lineage, { rollout: root.rollout, before: 0 }), undefined);
  const logical = logicalOffset(lineage, fork.rollout, 100)!;
  assert.equal(logical, rewound.meta.historyBase!.endByte + fork.meta.historyBase!.endByte + 100);
  assert.deepEqual(fileOffset(lineage, logical), { rollout: fork.rollout, offset: 100 });
  assert.deepEqual(fileOffset(lineage, 10), { rollout: root.rollout, offset: 10 });
  assert.equal(logicalOffset(lineage, root.rollout, root.bytes.length), undefined, 'past the part of the root the rewind kept');
  // An ancestor not found: the history starts at the file found last.
  const partial = codexLineage(fork, rollout => rollout === rewound.rollout ? rewound.meta : undefined);
  assert.deepEqual([partial.segments.map(segment => segment.rollout), partial.missing], [[rewound.rollout, fork.rollout], root.rollout]);
});

test('codex lineage: session_meta of a subagent, a rewind and a fork; thread kinds', () => {
  const child = main.find(file => file.meta.threadSource === 'subagent')!;
  assert.deepEqual([child.meta.parentThread, child.meta.agentPath, child.meta.subagentStart, threadKind(child.meta)], [root.meta.id, '/root/child_one', 91, 'subagent']);
  assert.equal(threadKind(root.meta), 'main');
  assert.equal(threadKind(sessionMeta(JSON.stringify({ type: 'session_meta', payload: { id: 'a', thread_source: 'guardian_review' } }))!), 'guardian');
  assert.equal(threadKind(sessionMeta(JSON.stringify({ type: 'session_meta', payload: { id: 'a', thread_source: 'tui_side_chat' } }))!), 'side');
  assert.equal(sessionMeta('{"type":"event_msg","payload":{}}'), undefined);
});

test('codex turn starts: the awk finds the task_started lines a read can start at', { skip }, () => {
  const path = onDisk(root);
  const out = execFileSync('sh', ['-c', `LC_ALL=C awk ${q(CODEX_TURN_STARTS_AWK)} ${q(path)}`]).toString('utf8').trim().split('\n').map(Number);
  assert.deepEqual(out, [0, ...starts(root)]);
});
