// CodexBackend reading saved threads from a CODEX_HOME built from the sandbox-made fixtures (no codex, no pane): the
// threads list without a database, the first read from a turn's start, older pages back across a rewind's and a
// fork's files, the turn rail's scan, a cold .zst file; and the window's alignment on the target (sh, awk) against
// its JavaScript twin (read.ts windowOf).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { repairSlices, type HistoryCursor, type HistoryPage } from '../src/backend/transcript-pages';
import { CodexBackend } from '../src/codex/backend';
import { codexWindowScript, decodeCodexWindow, windowOf, turnStarts } from '../src/codex/read';
import { codexLineage, rolloutOf, segmentContext } from '../src/codex/lineage';
import { translateLines } from '../src/codex/transcript';
import { completeLines } from '../src/agy/read';
import { MessageDisplay } from '../src/core/message-display';
import type { Workspace } from '../src/shared/types';

const FIXTURES = path.join(import.meta.dirname, 'fixtures/codex/transcripts');
const PLACEHOLDER = '/home/user/project';
const ORIGINAL = '01a2694d-4df8-7723-9a5f-60beb52cad81', REWIND = '01a2694d-bb26-79e1-88fa-ad7371b7bab6', FORK = '01a2694d-cc10-7ee3-9919-577ddba197a4';
const hasZstd = (() => { try { execFileSync('sh', ['-c', 'command -v zstd'], { stdio: 'ignore' }); return true; } catch { return false; } })();

/** A CODEX_HOME with the fixtures' rollouts in sessions/2026/12/12, their folder replaced by a real one of the same
 * length (history_base's byte offsets stay right). */
function codexHome() {
  const root = mkdtempSync('/tmp/lcx-'), work = path.join(root, 'pj'), home = path.join(root, 'ch'), day = path.join(home, 'sessions/2026/12/12');
  assert.equal(work.length, PLACEHOLDER.length);
  mkdirSync(work, { recursive: true }); mkdirSync(day, { recursive: true });
  for (const scenario of readdirSync(FIXTURES))
    for (const name of readdirSync(path.join(FIXTURES, scenario)).filter(name => name.endsWith('.jsonl')))
      writeFileSync(path.join(day, name), readFileSync(path.join(FIXTURES, scenario, name), 'utf8').replaceAll(PLACEHOLDER, work));
  writeFileSync(path.join(home, 'session_index.jsonl'), `${JSON.stringify({ id: ORIGINAL, thread_name: 'First name', updated_at: '2026-12-12T08:10:04Z' })}\n`
    + `${JSON.stringify({ id: ORIGINAL, thread_name: 'Renamed thread', updated_at: '2026-12-12T08:11:00Z' })}\n`);
  return { root, work, home, day };
}
/** The thread's whole history as one read would show it: each file's part translated in order (lineage.ts). */
function wholeHistory(day: string, thread: string, sessionId: string): MessageDisplay {
  const files = readdirSync(day).filter(name => name.endsWith('.jsonl'));
  const heads = new Map(files.map(name => { const text = readFileSync(path.join(day, name), 'utf8'); return [rolloutOf(name, text.slice(0, text.indexOf('\n')))!.rollout, { name, text }] as const; }));
  // The thread's newest file is its current one (a rewind's is named later).
  const current = files.filter(name => name.includes(thread)).sort().at(-1)!;
  const head = rolloutOf(current, readFileSync(path.join(day, current), 'utf8').split('\n')[0])!;
  const lineage = codexLineage(head, rollout => { const found = heads.get(rollout); return found && rolloutOf(found.name, found.text.split('\n')[0])!.meta; });
  const display = new MessageDisplay(sessionId);
  const records = lineage.segments.flatMap(segment => {
    const data = Buffer.from(heads.get(segment.rollout)!.text).subarray(0, segment.end);
    return translateLines(completeLines(data, true).lines, segmentContext(segment, { sessionId }));
  });
  display.ingestJsonl(Buffer.from(records.map(record => JSON.stringify(record) + '\n').join('')), true, false);
  return display;
}
const shown = (display: MessageDisplay) => display.getMessages().map(message => `${message.role}: ${message.text}`);

test('codex read: saved threads listed without a database, read from the end and paged back across files', { skip: process.platform === 'win32' && 'POSIX only', timeout: 60_000 }, async () => {
  const { root, work, home, day } = codexHome();
  const saved = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  const transport = new Transport(undefined, {});
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', `lcx-none-${process.pid}`, ...args].map(q).join(' '), 'codex');
  const workspace: Workspace = { id: 'codex-read', name: 'pj', kind: 'local', cwd: work, agent: 'codex' };
  try {
    // No state_5.sqlite: the rollouts' first lines (subagents left out), named from session_index.jsonl (the last name).
    const found = await backend.discover(workspace);
    const rows = new Map(found.sessions.map(session => [session.id, session]));
    assert.equal(found.diagnostic, undefined);
    assert.ok(!rows.has('01a2694d-a17e-7960-a3f7-f446ada436e6'), 'the subagent is not a conversation of its own');
    assert.deepEqual([rows.get(ORIGINAL)?.title, rows.get(ORIGINAL)?.status, rows.get(ORIGINAL)?.path], ['Renamed thread', 'history', `codex:${ORIGINAL}`]);
    assert.ok(rows.has(FORK));
    const scan = await backend.scanHistory({ kind: 'local' });
    assert.deepEqual(scan.projects.map(project => [project.cwd, project.exists]), [[work, true]]);
    // Claude Code's first screen (24 turns or 256 rows) holds all of these short histories: the first read goes back
    // through the files before the current one to the start (first-screen.ts).
    for (const thread of [ORIGINAL, FORK]) {
      const whole = new MessageDisplay(thread), first = await backend.readSession(workspace, thread);
      whole.ingestJsonl(first.jsonl, true, !!first.olderCursor);
      assert.deepEqual([shown(whole), first.olderCursor], [shown(wholeHistory(day, thread, thread)), undefined]);
    }
    // A first screen of one turn (the current file's), or of two (from a turn's start in a file before it): the rest in pages.
    for (const [thread, turns, minimum] of [[ORIGINAL, 1, 2], [FORK, 1, 3], [ORIGINAL, 2, 1], [FORK, 2, 2]] as const) {
      const paging = new CodexBackend(transport, (...args) => ['tmux', '-L', `lcx-none-${process.pid}`, ...args].map(q).join(' '), 'codex', undefined, undefined, { turns, rows: 256 });
      const display = new MessageDisplay(thread);
      const first = await paging.readSession(workspace, thread);
      assert.equal(first.active, false);
      assert.ok(first.olderCursor && first.olderCursor.before > 0);
      display.ingestJsonl(first.jsonl, true, true);
      assert.ok(display.getMessages().filter(message => message.role === 'user').length >= turns, `${turns} turns first`);
      // As the controller drains them (loadRewindHistory): every page, then one rebuild.
      let cursor: HistoryCursor | undefined = first.olderCursor;
      const pages: HistoryPage[] = [];
      while (cursor) {
        const page = await paging.readOlderHistory(workspace, thread, cursor, 0.1);
        assert.ok(!page.olderCursor || page.olderCursor.before < cursor.before, 'the cursor moves back');
        pages.push(page);
        cursor = page.olderCursor;
      }
      display.prependCompleteHistory(pages);
      assert.ok(pages.length >= minimum, `${pages.length} pages`);
      const whole = shown(wholeHistory(day, thread, thread));
      assert.deepEqual(shown(display), whole);
      // As the reader prepends them one by one (readHistory), each cut where a line's records start (lineStarts).
      const stepwise = new MessageDisplay(thread);
      paging.resetRead(workspace.id, thread);
      const again = await paging.readSession(workspace, thread);
      stepwise.ingestJsonl(again.jsonl, true, true);
      for (let at = again.olderCursor; at;) {
        const page = await paging.readOlderHistory(workspace, thread, at, 0.1);
        let next = page.olderCursor;
        for (const part of repairSlices(page, at, thread)) { stepwise.prependJsonl(part.jsonl, !!part.olderCursor, true, false); next = part.olderCursor ?? next; if (part.olderCursor) break; }
        at = next;
      }
      assert.deepEqual(shown(stepwise), whole);
      // The rail's scan of what is before the first read: every prompt the whole history shows there, in order.
      const tip = new MessageDisplay(thread);
      tip.ingestJsonl(again.jsonl, true, true);
      const oldest = JSON.parse(again.jsonl.toString('utf8').split('\n')[0]) as { parentUuid?: string };
      const scan = await paging.turnIndex(workspace, thread, again.olderCursor!, oldest.parentUuid!);
      const before = whole.slice(0, whole.length - shown(tip).length).filter(row => row.startsWith('user: ')).map(row => row.slice(6));
      // The original file compacted before its last turn: the rail goes back to that compaction (and draws it); without
      // one before the first screen, to the history's start.
      if (turns === 1) assert.ok(scan.compaction && scan.entries.length >= 1);
      else assert.ok(scan.compaction || scan.entries.length === before.length);
      assert.deepEqual(scan.entries.map(entry => entry.prompt), before.slice(before.length - scan.entries.length).map(text => text.replace(/\s+/g, ' ').trim()));
      assert.ok(scan.entries.every((entry, index) => index === 0 || entry.offset > scan.entries[index - 1].offset));
    }
  } finally {
    await transport.dispose();
    if (saved === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

test('codex read: a rewind\'s new file read while its first line is being written waits for it, keeping the history before', { skip: process.platform === 'win32' && 'POSIX only', timeout: 60_000 }, async () => {
  // A loaded macOS CI runner read the rewind's rollout before Codex had written its session_meta (with history_base):
  // taken as having no history before it, the prompts above the rewind were gone from Lectern for good.
  const { root, work, home, day } = codexHome();
  const saved = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  const transport = new Transport(undefined, {});
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', `lcx-none-${process.pid}`, ...args].map(q).join(' '), 'codex');
  const workspace: Workspace = { id: 'codex-first-line', name: 'pj', kind: 'local', cwd: work, agent: 'codex' };
  try {
    const current = path.join(day, readdirSync(day).filter(name => name.includes(ORIGINAL) && name.includes(REWIND)).sort().at(-1)!);
    const text = readFileSync(current), first = text.indexOf(10);
    for (const partial of [Buffer.alloc(0), text.subarray(0, Math.floor(first / 2))]) {
      writeFileSync(current, partial);
      const early = await backend.readSession(workspace, ORIGINAL);
      assert.equal(early.jsonl.length, 0, `${partial.length} bytes: nothing read yet`);
      writeFileSync(current, text); // the same file (inode), now whole
      const display = new MessageDisplay(ORIGINAL), read = await backend.readSession(workspace, ORIGINAL);
      display.ingestJsonl(read.jsonl, true, !!read.olderCursor);
      assert.deepEqual(shown(display), shown(wholeHistory(day, ORIGINAL, ORIGINAL)), `${partial.length} bytes first: the history before the rewind too`);
      backend.resetRead(workspace.id, ORIGINAL);
    }
  } finally {
    await transport.dispose();
    if (saved === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

test('codex read: the first window starts at a turn on the target as here; a .zst reads the same, with or without zstd there', { skip: process.platform === 'win32' && 'POSIX only', timeout: 60_000 }, async () => {
  const { root, work, home, day } = codexHome();
  const saved = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  const run = (script: string) => execFileSync('sh', ['-c', script], { maxBuffer: 64 * 1024 * 1024, env: process.env });
  try {
    const original = path.join(day, readdirSync(day).find(name => name.endsWith(`-${ORIGINAL}.jsonl`))!), whole = readFileSync(original);
    for (const tail of [16 * 1024, 64 * 1024, 200 * 1024]) {
      // The rewind's file is the thread's current one: read the original by a thread id only it has (a copy under it).
      const copy = path.join(day, 'rollout-2026-12-12T09-00-00-01a26900-0000-7000-8000-000000000001.jsonl');
      copyFileSync(original, copy);
      const window = decodeCodexWindow(run(codexWindowScript('01a26900-0000-7000-8000-000000000001', undefined, undefined, tail)));
      assert.deepEqual([window.start, window.aligned], Object.values(windowOf(whole, tail)));
      assert.ok(turnStarts(whole).includes(window.start), `${tail}: starts at a turn`);
      assert.equal(window.start + window.data.length, whole.length);
      assert.equal(window.meta, whole.subarray(0, whole.indexOf(10)).toString('utf8'));
      assert.equal(window.firstLineDone, true);
      rmSync(copy);
    }
    // A cold file: zstd on the target decompresses it; without, the compressed bytes come over and are decompressed here.
    if (hasZstd) {
      const copy = path.join(day, 'rollout-2026-12-12T09-00-00-01a26900-0000-7000-8000-000000000002.jsonl');
      copyFileSync(original, copy);
      run(`zstd -q --rm ${q(copy)}`);
      const there = decodeCodexWindow(run(codexWindowScript('01a26900-0000-7000-8000-000000000002', undefined)));
      assert.equal(there.file, `${copy}.zst`);
      assert.deepEqual([there.start, there.data.equals(whole.subarray(there.start)), there.size], [windowOf(whole).start, true, whole.length]);
      const bytes = readFileSync(`${copy}.zst`), inode = run(`ls -di ${q(`${copy}.zst`)} | awk '{print $1}'`).toString().trim();
      const here = decodeCodexWindow(Buffer.concat([Buffer.from(`zst ${inode} ${bytes.length}\n${copy}.zst\n`), bytes]));
      assert.deepEqual([here.start, here.data.equals(there.data), here.meta, here.inode], [there.start, true, there.meta, inode]);
      // Read again with the cursor of that read: nothing new (a .zst does not change).
      const same = decodeCodexWindow(run(codexWindowScript('01a26900-0000-7000-8000-000000000002', { file: there.file, inode: there.inode, offset: there.size })));
      assert.equal(same.same, true);
      // A backend pages back through it like any file of the history.
      run(`zstd -q --rm ${q(original)}`);
      const transport = new Transport(undefined, {});
      const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', `lcx-none-${process.pid}`, ...args].map(q).join(' '), 'codex');
      const workspace: Workspace = { id: 'codex-zst', name: 'pj', kind: 'local', cwd: work, agent: 'codex' };
      try {
        const display = new MessageDisplay(ORIGINAL), first = await backend.readSession(workspace, ORIGINAL), pages: HistoryPage[] = [];
        display.ingestJsonl(first.jsonl, true, true);
        for (let at = first.olderCursor; at;) { const page = await backend.readOlderHistory(workspace, ORIGINAL, at, 0.1); pages.push(page); at = page.olderCursor; }
        display.prependCompleteHistory(pages);
        run(`zstd -q -d --rm ${q(`${original}.zst`)}`);
        assert.deepEqual(shown(display), shown(wholeHistory(day, ORIGINAL, ORIGINAL)));
      } finally { await transport.dispose(); }
    }
  } finally {
    if (saved === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = saved;
    rmSync(root, { recursive: true, force: true });
  }
});
