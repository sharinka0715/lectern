// A long Codex CLI conversation (scripts/codex-matrix/big-history.mjs: 300 turns cloned from a real 0.177.3 turn,
// a /compact every 100, images of 300 KB every 25 prompts, a rewind's file, a fork, the oldest file .zst) read by
// CodexBackend as the app does: the first read, every older page back to the start, the rail's scan of what was not
// read (through the .zst with zstd on the target, as without it). No codex needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { Transport, quoteShell as q } from '../src/backend/transport';
import type { HistoryCursor, HistoryPage } from '../src/backend/transcript-pages';
import { CodexBackend } from '../src/codex/backend';
import { MessageDisplay } from '../src/core/message-display';
import type { Workspace } from '../src/shared/types';
import { writeBigHistory } from '../scripts/codex-matrix/big-history.mjs';

const hasZstd = (() => { try { execFileSync('sh', ['-c', 'command -v zstd'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const THREAD = '01a26aff-0000-7000-8000-000000000001';

test('codex big history: 300 turns over three files (one .zst) read from the end, paged to the start, the rail scanned', { skip: process.platform === 'win32' && 'POSIX only', timeout: 120_000 }, async () => {
  const root = mkdtempSync('/tmp/lcx-big-'), work = path.join(root, 'project'), home = path.join(root, 'codex');
  mkdirSync(work, { recursive: true });
  const history = writeBigHistory({ codexHome: home, thread: THREAD, cwd: work, turns: 300, compactEvery: 100, imageEvery: 25, imageBytes: 300_000, rewindAt: 250, fork: true, zst: true });
  const saved = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  const transport = new Transport(undefined, {});
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', `lcx-big-${process.pid}`, ...args].map(q).join(' '), 'codex');
  const workspace: Workspace = { id: 'codex-big', name: 'project', kind: 'local', cwd: work, agent: 'codex' };
  const prompts = (display: MessageDisplay) => display.getMessages().filter(message => message.role === 'user').map(message => message.text);
  try {
    const thread = history.fork!;
    const display = new MessageDisplay(thread);
    const first = await backend.readSession(workspace, thread);
    display.ingestJsonl(first.jsonl, true, !!first.olderCursor);
    const firstShown = prompts(display);
    // The first read: the current file (the fork's 3 turns) and, before it, the rewind's from a turn's start, to Claude
    // Code's first screen of 24 turns (first-screen.ts).
    assert.deepEqual(firstShown, history.shown.slice(-24));
    assert.ok(first.olderCursor && firstShown.length < history.shown.length, `${firstShown.length} turns read first`);
    // The rail's scan of the turns not read: back to the last compaction (turn 200, in the .zst file).
    const oldest = JSON.parse(first.jsonl.toString('utf8').split('\n')[0]) as { parentUuid?: string };
    const scan = await backend.turnIndex(workspace, thread, first.olderCursor!, oldest.parentUuid!);
    const unread = history.shown.slice(0, history.shown.length - firstShown.length);
    const sinceCompaction = unread.slice(unread.indexOf(history.shown.find(text => text.startsWith('问题 201：'))!));
    const opens = (entry: { prompt: string }, text: string) => entry.prompt.replace(/…$/u, '').length > 10 && text.replace(/\s+/gu, ' ').startsWith(entry.prompt.replace(/…$/u, '').slice(0, 30));
    if (hasZstd) {
      assert.ok(scan.compaction, 'the scan reached the compaction in the .zst file');
      assert.equal(scan.entries.length, sinceCompaction.length);
      scan.entries.forEach((entry, i) => assert.ok(opens(entry, sinceCompaction[i]), `${entry.prompt} / ${sinceCompaction[i]}`));
    } else {
      assert.ok(scan.entries.length <= sinceCompaction.length);
      scan.entries.forEach((entry, i) => assert.ok(opens(entry, sinceCompaction.at(i - scan.entries.length)!), entry.prompt));
    }
    // Every older page back to the start: the whole history, the rewound branch left out, the images shown with their prompts.
    let cursor: HistoryCursor | undefined = first.olderCursor;
    const pages: HistoryPage[] = [];
    while (cursor) {
      const page = await backend.readOlderHistory(workspace, thread, cursor, 3);
      assert.ok(!page.olderCursor || page.olderCursor.before < cursor.before, 'the cursor moves back');
      pages.push(page);
      cursor = page.olderCursor;
    }
    display.prependCompleteHistory(pages);
    assert.deepEqual(prompts(display), history.shown);
    assert.ok(!prompts(display).some(text => text.startsWith('被回退的问题')), 'the rewound branch is not shown');
    const pictured = display.getMessages().filter(message => message.role === 'user' && message.attachments?.length).map(message => message.text);
    assert.deepEqual(pictured, history.shown.filter(text => Number(/^问题 (\d+)：/u.exec(text)?.[1]) % 25 === 0), 'each image with its prompt, once');
    // Each reply ends with its time.
    assert.ok(display.getMessages().filter(message => message.role === 'assistant' && message.timing).length >= 290);
  } finally {
    await transport.dispose();
    if (saved === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

test('codex big history: a .zst sent whole (no zstd on the target) comes over once; its later pages are cut here', async () => {
  const { codexOlderScript, decodeCodexOlder } = await import('../src/codex/read');
  const { zstdCompressSync } = await import('node:zlib');
  const lines = Array.from({ length: 4000 }, (_, i) => JSON.stringify({ ordinal: i, type: 'event_msg', payload: i % 20 === 0 ? { type: 'task_complete', turn_id: `t${i}` } : { type: 'token_count', n: 'x'.repeat(300) } }));
  const whole = Buffer.from(lines.join('\n') + '\n'), compressed = zstdCompressSync(whole);
  let kept: Buffer | undefined;
  const first = decodeCodexOlder(Buffer.concat([Buffer.from(`zst 42 ${compressed.length}\n`), compressed]), whole.length, 64 * 1024, undefined, bytes => { kept = bytes; });
  assert.ok(kept && kept.equals(whole));
  // The next page: only the header line comes (the script leaves the file out), the bytes are the kept ones.
  assert.doesNotMatch(codexOlderScript('/x.jsonl.zst', '42', first.start, 64 * 1024, true), /cat "\$f"/);
  assert.match(codexOlderScript('/x.jsonl.zst', '42', first.start, 64 * 1024), /cat "\$f"/);
  const second = decodeCodexOlder(Buffer.from(`zst 42 ${compressed.length}\n`), first.start, 64 * 1024, kept);
  const direct = decodeCodexOlder(Buffer.concat([Buffer.from(`zst 42 ${compressed.length}\n`), compressed]), first.start, 64 * 1024);
  assert.deepEqual([second.start, second.aligned, second.data.equals(direct.data)], [direct.start, direct.aligned, true]);
  assert.ok(second.data.toString().startsWith('{"ordinal":') && second.data.length > 0);
});
