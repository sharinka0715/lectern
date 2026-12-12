// A Codex CLI first screen after a rewind or a /fork (src/codex/first-screen.ts): the new rollout file holds only the
// turns since, so the first read goes on into the files before it, to Claude Code's 24 turns or 256 rows, each older
// page cut at a turn's start. Read so, then paged back, as one read, or while the file grows in parts: the same history
// and activity. No codex needed (scripts/codex-matrix/big-history.mjs writes the files).
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { repairSlices, type HistoryCursor } from '../src/backend/transcript-pages';
import { CodexBackend } from '../src/codex/backend';
import { FIRST_SCREEN, firstScreenPart, screenCount, screenFull, type PageLine } from '../src/codex/first-screen';
import { codexLineage, rolloutOf, segmentContext } from '../src/codex/lineage';
import { CodexTopology, translateLines } from '../src/codex/transcript';
import { completeLines } from '../src/agy/read';
import { MessageDisplay } from '../src/core/message-display';
import type { SessionActivity } from '../src/shared/activity';
import type { Workspace } from '../src/shared/types';
import { writeBigHistory } from '../scripts/codex-matrix/big-history.mjs';

const S = '01a26aff-0000-7000-8000-0000000000f1';
const prompt = (text: string) => ({ type: 'user', sessionId: S, uuid: `u-${text}`, message: { role: 'user', content: text } });
const reply = (text: string) => ({ type: 'assistant', sessionId: S, uuid: `a-${text}`, message: { role: 'assistant', content: [{ type: 'text', text }] } });
const quiet = { type: 'system', subtype: 'codex_line', isMeta: true, codexLine: 'token_count', sessionId: S };

test('codex first screen: turns and rows counted as Claude Code counts them, a page cut at the latest turn start that fills it', () => {
  // A line Codex keeps for itself is no row; a prompt is a turn and a row.
  assert.deepEqual(screenCount([prompt('a'), quiet, reply('a'), quiet], S), { turns: 1, rows: 2 });
  assert.equal(screenFull({ turns: 24, rows: 0 }), true);
  assert.equal(screenFull({ turns: 0, rows: 256 }), true);
  assert.equal(screenFull({ turns: 23, rows: 255 }), false);
  assert.deepEqual(FIRST_SCREEN, { turns: 24, rows: 256 });
  // Five turns from 1000, 100 bytes each: a prompt line, a reply line and one Codex keeps for itself.
  const lines: PageLine[] = [], turnStarts: number[] = [];
  for (let turn = 0; turn < 5; turn++) {
    const at = 1000 + turn * 100;
    turnStarts.push(at);
    lines.push({ offset: at + 10, records: [prompt(`p${turn}`)] }, { offset: at + 40, records: [reply(`r${turn}`)] }, { offset: at + 70, records: [quiet] });
  }
  const cursor: HistoryCursor = { before: 1500, inode: '7', size: 9000 };
  const page = { lines, start: 1000, turnStarts: [...turnStarts, 1500], olderCursor: { ...cursor, before: 1000 } };
  // 22 turns shown: two more fill it, the page's last two from their turn's start (the cursor goes on from there).
  const two = firstScreenPart(page, { turns: 22, rows: 40 }, S, cursor);
  assert.equal(two.full, true);
  assert.deepEqual(two.lines.map(line => line.offset), [1310, 1340, 1370, 1410, 1440, 1470]);
  assert.deepEqual([two.count, two.olderCursor], [{ turns: 24, rows: 44 }, { ...cursor, before: 1300 }]);
  // Rows fill it first: 250 shown, three turns of two rows more.
  const rows = firstScreenPart(page, { turns: 3, rows: 250 }, S, cursor);
  assert.deepEqual([rows.lines.length, rows.count, rows.olderCursor?.before], [9, { turns: 6, rows: 256 }, 1200]);
  // Not full with all of it: the whole page, and the cursor before it.
  const all = firstScreenPart(page, { turns: 1, rows: 2 }, S, cursor);
  assert.deepEqual([all.full, all.lines.length, all.count, all.olderCursor?.before], [false, 15, { turns: 6, rows: 12 }, 1000]);
  // A page at the history's start, cut at its very start: no cursor before it.
  const start = firstScreenPart({ ...page, start: 0, turnStarts: [0, 1100], olderCursor: undefined, lines: lines.map(line => ({ ...line, offset: line.offset - 1000 })) },
    { turns: 19, rows: 0 }, S, cursor);
  assert.deepEqual([start.full, start.lines.length, start.olderCursor], [true, 15, undefined]);
});

/** The whole history of `files`' newest thread `thread` as one read shows it (each file's part translated in order). */
function wholeHistory(files: string[], thread: string): MessageDisplay {
  const heads = new Map(files.map(file => { const text = readFileSync(file, 'utf8'); return [rolloutOf(path.basename(file), text.slice(0, text.indexOf('\n')))!.rollout, { file, text }] as const; }));
  const current = files.filter(file => file.includes(thread)).sort().at(-1)!;
  const head = rolloutOf(path.basename(current), readFileSync(current, 'utf8').split('\n')[0])!;
  const lineage = codexLineage(head, rollout => { const found = heads.get(rollout); return found && rolloutOf(path.basename(found.file), found.text.split('\n')[0])!.meta; });
  const records = lineage.segments.flatMap(segment => translateLines(completeLines(Buffer.from(heads.get(segment.rollout)!.text).subarray(0, segment.end), true).lines,
    segmentContext(segment, { sessionId: thread }), new CodexTopology()));
  const display = new MessageDisplay(thread);
  display.ingestJsonl(Buffer.from(records.map(record => JSON.stringify(record) + '\n').join('')), true, false);
  return display;
}
const prompts = (display: MessageDisplay) => display.getMessages().filter(message => message.role === 'user').map(message => message.text);
const shown = (display: MessageDisplay) => display.getMessages().map(message => `${message.role}: ${message.text}`);
const activity = (display: MessageDisplay) => display.activity.snapshot(true).map(({ updatedAt: _u, ...item }: SessionActivity) => item).sort((a, b) => a.id.localeCompare(b.id));
/** Every older page back to the history's start, prepended one by one (the controller's readHistory: cut where lines start). */
async function pageBack(backend: CodexBackend, workspace: Workspace, thread: string, display: MessageDisplay, cursor: HistoryCursor | undefined) {
  let pages = 0;
  for (let at = cursor; at; pages++) {
    const page = await backend.readOlderHistory(workspace, thread, at, 0.25);
    assert.ok(!page.olderCursor || page.olderCursor.before < at.before, 'the cursor moves back');
    let next = page.olderCursor;
    for (const part of repairSlices(page, at, thread)) { display.prependJsonl(part.jsonl, !!part.olderCursor, true, false); next = part.olderCursor ?? next; if (part.olderCursor) break; }
    at = next;
  }
  return pages;
}

test('codex first screen: after a rewind and a fork, 24 turns across the files; then paged back, read whole, or read as it grows: the same', { skip: process.platform === 'win32' && 'POSIX only', timeout: 120_000 }, async () => {
  const root = mkdtempSync('/tmp/lcx-first-'), work = path.join(root, 'project'), home = path.join(root, 'codex');
  mkdirSync(work, { recursive: true });
  const history = writeBigHistory({ codexHome: home, thread: '01a26aff-0000-7000-8000-0000000000e1', cwd: work, turns: 120, compactEvery: 50, imageEvery: 30, imageBytes: 40_000, rewindAt: 100, fork: true });
  const thread = history.fork!, saved = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  const transport = new Transport(undefined, {});
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', `lcx-first-${process.pid}`, ...args].map(q).join(' '), 'codex');
  const workspace: Workspace = { id: 'codex-first', name: 'project', kind: 'local', cwd: work, agent: 'codex' };
  try {
    const whole = wholeHistory(history.files, thread);
    assert.deepEqual(prompts(whole), history.shown);
    // The fork's file has its 3 turns: the first read takes 21 more from the rewind's file, from a turn's start.
    const first = await backend.readSession(workspace, thread);
    const display = new MessageDisplay(thread);
    display.ingestJsonl(first.jsonl, true, !!first.olderCursor);
    assert.deepEqual(prompts(display), history.shown.slice(-24));
    assert.ok(first.olderCursor && first.olderCursor.before > 0);
    // Paged back to the start: the whole history, its activity too.
    assert.ok(await pageBack(backend, workspace, thread, display, first.olderCursor) >= 2);
    assert.deepEqual(shown(display), shown(whole));
    assert.deepEqual(activity(display), activity(whole));
    // Polled again: nothing new, nothing read twice.
    const again = await backend.readSession(workspace, thread);
    assert.deepEqual([again.reset, again.jsonl.length], [false, 0]);

    // The fork's file as Codex writes it (its first line, then the rest in parts), read at each part from a new reader.
    const forkFile = history.files.at(-1)!, bytes = readFileSync(forkFile), head = bytes.indexOf(10) + 1;
    for (const size of [997, 8192]) {
      writeFileSync(forkFile, bytes.subarray(0, head));
      const fresh = new CodexBackend(transport, (...args) => ['tmux', '-L', `lcx-first-${process.pid}`, ...args].map(q).join(' '), 'codex');
      const live = new MessageDisplay(thread);
      let older: HistoryCursor | undefined, firstRead = true;
      for (let at = head; ; at = Math.min(bytes.length, at + size)) {
        if (at > head) appendFileSync(forkFile, bytes.subarray(Math.max(head, at - size), at));
        for (let more = true; more;) {
          const read = await fresh.readSession(workspace, thread);
          if (read.reset) { older = read.olderCursor; live.ingestJsonl(read.jsonl, true, !!read.olderCursor); assert.ok(firstRead, 'one reset'); firstRead = false; }
          else live.ingestJsonl(read.jsonl);
          more = read.hasMore;
        }
        if (at >= bytes.length) break;
      }
      // The first screen before the fork's turns came: the rewind's last 24 (its file had no turn yet).
      assert.ok(older && older.before > 0);
      await pageBack(fresh, workspace, thread, live, older);
      assert.deepEqual(shown(live), shown(whole), `read in parts of ${size} bytes`);
      assert.deepEqual(activity(live), activity(whole), `activity read in parts of ${size} bytes`);
    }
  } finally {
    await transport.dispose();
    if (saved === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = saved;
    rmSync(root, { recursive: true, force: true });
  }
});
