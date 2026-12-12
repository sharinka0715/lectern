// Older pages of a compressed Codex CLI rollout (.jsonl.zst, as Codex leaves files older than a week): zstd on the
// target decompresses it once, into a private copy (src/codex/read.ts ZST_COPY) that every later page and the turn
// rail's scan read; the copy goes once the pages reach the file's start, or 10 minutes after its last read; a directory
// that is not the user's own is not used. A zstd on PATH that logs its calls counts the decompressions. No codex needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Transport, quoteShell as q } from '../src/backend/transport';
import type { HistoryCursor } from '../src/backend/transcript-pages';
import { CodexBackend } from '../src/codex/backend';
import { MessageDisplay } from '../src/core/message-display';
import type { Workspace } from '../src/shared/types';
import { writeBigHistory } from '../scripts/codex-matrix/big-history.mjs';

const zstd = (() => { try { return execFileSync('sh', ['-c', 'command -v zstd']).toString().trim(); } catch { return ''; } })();
const THREAD = '01a26aff-0000-7000-8000-0000000000c1';

test('codex .zst pages: one decompression for all its pages and the rail, a private copy gone at the file\'s start, when old, or on quitting', { skip: (process.platform === 'win32' || !zstd) && 'POSIX with zstd only', timeout: 120_000 }, async () => {
  const root = mkdtempSync('/tmp/lcx-zst-'), work = path.join(root, 'project'), home = path.join(root, 'codex'), tmp = path.join(root, 'tmp'), bin = path.join(root, 'bin'), log = path.join(root, 'zstd.log');
  for (const dir of [work, tmp, bin]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(bin, 'zstd'), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${q(log)}\nexec ${q(zstd)} "$@"\n`);
  chmodSync(path.join(bin, 'zstd'), 0o755);
  const history = writeBigHistory({ codexHome: home, thread: THREAD, cwd: work, turns: 160, imageEvery: 20, imageBytes: 150_000, rewindAt: 120, zst: true });
  const saved = { CODEX_HOME: process.env.CODEX_HOME, TMPDIR: process.env.TMPDIR, LECTERN_LOCAL_PATH: process.env.LECTERN_LOCAL_PATH };
  Object.assign(process.env, { CODEX_HOME: home, TMPDIR: tmp, LECTERN_LOCAL_PATH: `${bin}:${process.env.PATH}` });
  const transport = new Transport(undefined, {});
  const workspace: Workspace = { id: 'codex-zst', name: 'project', kind: 'local', cwd: work, agent: 'codex' };
  const backendOf = () => new CodexBackend(transport, (...args) => ['tmux', '-L', `lcx-zst-${process.pid}`, ...args].map(q).join(' '), 'codex');
  const decompressions = () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(line => / -dc/.test(` ${line}`)).length : 0;
  const copies = path.join(tmp, `lectern-codex-${process.getuid!()}`);
  const listed = () => existsSync(copies) ? readdirSync(copies) : [];
  const prompts = (display: MessageDisplay) => display.getMessages().filter(message => message.role === 'user').map(message => message.text);
  /** The first read, then (`scan`) the rail's scan, then every page back to the start; the copies seen while paging. */
  const readAll = async (backend: CodexBackend, scan: boolean) => {
    const display = new MessageDisplay(THREAD), first = await backend.readSession(workspace, THREAD);
    display.ingestJsonl(first.jsonl, true, !!first.olderCursor);
    const before = decompressions();
    if (scan) {
      const oldest = JSON.parse(first.jsonl.toString('utf8').split('\n')[0]) as { parentUuid?: string };
      assert.ok((await backend.turnIndex(workspace, THREAD, first.olderCursor!, oldest.parentUuid!)).entries.length > 100, 'the rail reads the .zst');
    }
    const seen = new Set<string>(), modes = new Set<number>();
    let pages = 0;
    for (let cursor: HistoryCursor | undefined = first.olderCursor; cursor; pages++) {
      const page = await backend.readOlderHistory(workspace, THREAD, cursor, 0.25);
      display.prependJsonl(page.jsonl, !!page.olderCursor, true, false);
      for (const name of listed()) seen.add(name);
      if (existsSync(copies)) modes.add(statSync(copies).mode & 0o777);
      cursor = page.olderCursor;
    }
    return { display, pages, decompressed: decompressions() - before, seen, modes };
  };
  try {
    // Paged from the end: the first page into the .zst decompresses it into the copy, the others read it.
    const paged = await readAll(backendOf(), false);
    assert.deepEqual(prompts(paged.display), history.shown);
    assert.ok(paged.pages > 8, `${paged.pages} pages`);
    assert.equal(paged.decompressed, 1);
    assert.equal(paged.seen.size, 1);
    assert.match([...paged.seen][0], /^\d+-\d+-\d+\.jsonl$/);
    assert.deepEqual([...paged.modes], [0o700]);
    // Read back to the file's start: no copy left, nor its directory.
    assert.ok(!existsSync(copies));
    // The rail's scan makes the copy; the pages after it decompress nothing.
    const scanned = await readAll(backendOf(), true);
    assert.deepEqual([prompts(scanned.display), scanned.decompressed, listed()], [history.shown, 1, []]);
    // A copy not read for more than 10 minutes goes at the next read (here a page of the .zst).
    mkdirSync(copies, { recursive: true });
    const stale = path.join(copies, '1-2-3.jsonl'), old = new Date(Date.now() - 20 * 60_000);
    writeFileSync(stale, 'old'); utimesSync(stale, old, old);
    await readAll(backendOf(), false);
    assert.ok(!existsSync(stale));
    // Paged part of the way into the .zst: the copy stays; an old one goes at the next poll of the conversation (its
    // directory too, once empty); quitting clears the rest.
    const partway = backendOf(), first = await partway.readSession(workspace, THREAD);
    let cursor: HistoryCursor | undefined = first.olderCursor;
    while (cursor && !listed().length) cursor = (await partway.readOlderHistory(workspace, THREAD, cursor, 0.25)).olderCursor;
    assert.ok(cursor && listed().length === 1, 'a copy while the .zst is read');
    const kept = path.join(copies, listed()[0]);
    utimesSync(kept, old, old);
    await partway.readSession(workspace, THREAD);
    assert.ok(!existsSync(copies), 'the poll swept the old copy and its directory');
    await partway.readOlderHistory(workspace, THREAD, cursor, 0.25);
    assert.equal(listed().length, 1);
    await partway.dispose();
    assert.ok(!existsSync(copies), 'quitting cleared it');
    // A directory that is not a real one of the user's (a link): unused, nothing written where it points; pages as before.
    rmSync(copies, { recursive: true, force: true });
    const elsewhere = path.join(root, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, copies);
    const linked = await readAll(backendOf(), false);
    assert.deepEqual([prompts(linked.display), readdirSync(elsewhere)], [history.shown, []]);
    assert.ok(linked.decompressed > 1, 'each page decompresses up to its end, as before');
  } finally {
    await transport.dispose();
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(root, { recursive: true, force: true });
  }
});
