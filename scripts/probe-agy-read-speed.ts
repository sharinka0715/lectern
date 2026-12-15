// npx tsx scripts/probe-agy-read-speed.ts [--parts env,spawn,awk,awk-cost,reads,sqlite,replay] [--scanner auto|awk|perl] [--repeat 3] [--big-mib 24] [--fixtures a,b]
// A measurement, not a test (in no suite): what an Antigravity CLI read costs on this computer, part by part.
// Parts: env (shell, awk and tools), spawn (an empty command), awk (each scan alone over sample files, and Perl's),
// awk-cost (where an awk pass spends its time, and other tools reading the same bytes), reads (first read, polls and
// older pages through AgyBackend), sqlite (the step end query), replay (the reads of tests/agy-read-modes.test.ts's first
// case, by sample and read mode, with the target commands they ran).
// Findings (2026-12-15, GitHub runners; docs/agy.md「macOS 目标机上的读取速度」): the test's first case took 330–430 s
// on macOS and 40 s on Linux. macOS's awk (BWK 20200816) and BSD `tail -c +N` read a byte at a time, 22–40 MB/s, where
// head, grep, sed, dd and Perl take 10–40 ms for 24 MiB; 92% of the case is its reads from the end and older pages, each
// over a line longer than TAIL_BYTES (2 MiB; agy itself cuts fields over about 4 KB), but a real long conversation pays
// the same per byte (24 MiB: a first read 1.6 s, an older page 1.3–1.5 s). Commands also start slower there (2–4.5 ms
// a process, 0.3 ms on Linux). macOS targets now read more than PERL_FROM with Perl (--scanner perl; awk: as before).
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AgyBackend } from '../src/agy/backend';
import { agySqliteScript } from '../src/agy/discovery';
import { AGY_INDEX_AWK, AGY_STATE_AWK, TAIL_BYTES, linesBefore } from '../src/agy/read';
import { STEP_ENDS_AWK, STEP_ENDS_PERL, agyDatabasePath } from '../src/agy/step-times';
import { agyTurnIndexScript } from '../src/agy/turn-index';
import { repairSlices, type HistoryCursor } from '../src/backend/transcript-pages';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { MessageDisplay } from '../src/core/message-display';
import type { Workspace } from '../src/shared/types';

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const PARTS = new Set(option('--parts', 'env,spawn,awk,reads,sqlite,replay').split(','));
const REPEAT = Math.max(1, Number(option('--repeat', '3'))), BIG_MIB = Number(option('--big-mib', '24'));
// --scanner awk|perl: the reads as on a Linux target (awk, tail) or as on a macOS one (Perl where installed), whatever
// this computer is (AgyBackend takes it from the target's uname); auto: this computer's.
const SCANNER = option('--scanner', 'auto');
if (SCANNER !== 'auto') {
  const backend = AgyBackend.prototype as unknown as { locate: (...call: unknown[]) => Promise<{ os: string }> }, locate = backend.locate;
  backend.locate = async function (this: unknown, ...call: unknown[]) { return { ...await locate.apply(this, call), os: SCANNER === 'perl' ? 'Darwin' : 'Linux' }; };
}
const started = performance.now();
const log = (line: string) => console.log(`[${((performance.now() - started) / 1000).toFixed(1).padStart(7)}s] ${line}`);
const fmt = (ms: number) => ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(1)} ms`;
/** The median wall time of `REPEAT` (or `times`) runs of `run`, in ms. */
async function median(run: () => unknown, times = REPEAT): Promise<number> {
  const all: number[] = [];
  for (let i = 0; i < times; i++) { const t = performance.now(); await run(); all.push(performance.now() - t); }
  return all.sort((a, b) => a - b)[Math.floor(all.length / 2)];
}

// Every target command Transport runs, counted by tag (and its wall time, from the call until its output is back).
const meter = { n: 0, ms: 0, tags: new Map<string, { n: number; ms: number }>() };
const run = Transport.prototype.run;
Transport.prototype.run = async function (this: Transport, ...call: Parameters<Transport['run']>) {
  const t = performance.now();
  try { return await run.apply(this, call); } finally {
    const ms = performance.now() - t, tag = call[2]?.tag ?? '?', item = meter.tags.get(tag) ?? { n: 0, ms: 0 };
    meter.n++; meter.ms += ms; item.n++; item.ms += ms; meter.tags.set(tag, item);
  }
};

const root = realpathSync(mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-agy-speed-')));
process.env.HOME = root;
const conversation = '5e1f0c2a-7d3b-4c8e-9a10-000000000001';
const logs = path.join(root, '.gemini', 'antigravity-cli', 'brain', conversation, '.system_generated', 'logs');
mkdirSync(logs, { recursive: true });
const transcript = path.join(logs, 'transcript.jsonl'), files = path.join(root, 'files');
mkdirSync(files);
const workspace: Workspace = { id: 'speed', name: 'speed', kind: 'local', cwd: root, agent: 'agy' };
const sh = (script: string) => spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

// The transcripts the read-modes test reads (tests/agy-read-modes.test.ts), as agy writes them, and the files below.
const fixtureDir = new URL('../tests/fixtures/agy/', import.meta.url);
const only = option('--fixtures', '').split(',').filter(Boolean);
const fixtures = readdirSync(fixtureDir).filter(name => name.endsWith('.transcript.jsonl') && (!only.length || only.some(part => name.includes(part)))).sort();
const fixture = (name: string) => Buffer.from(readFileSync(new URL(name, fixtureDir), 'utf8').split('\n')
  .map(line => line.startsWith('{"step_index": ') ? JSON.stringify(JSON.parse(line)) : line).join('\n'));
/** `data` with its line `line` longer than TAIL_BYTES (as the test pads it: before its content, thinking or calls). */
function padded(data: Buffer, line: number) {
  const lines = data.toString('utf8').split('\n'), padding = `"lectern_padding":"${'x'.repeat(TAIL_BYTES + 4096)}",`;
  const at = ['"content":', '"thinking":', '"tool_calls":'].map(key => lines[line].indexOf(`,${key}`)).find(index => index > 0);
  lines[line] = at === undefined ? lines[line].replace(/\}$/, `,${padding.slice(0, -1)}}`) : `${lines[line].slice(0, at + 1)}${padding}${lines[line].slice(at + 1)}`;
  return Buffer.from(lines.join('\n'));
}
const lineCount = (data: Buffer) => data.toString('utf8').split('\n').filter(Boolean).length;
/** The files the awk and read parts measure: the largest sample; it with its middle line longer than TAIL_BYTES; a
 * conversation of about --big-mib MiB (every sample over and over, a padded copy every ~6 MiB: long lines as agy
 * writes for a large tool output); one line of 2 MiB alone; and 8 such lines. */
function sampleFiles(): Record<string, Buffer> {
  const turn = fixture('steps-turn.transcript.jsonl'), long = padded(turn, Math.floor(lineCount(turn) / 2));
  const every = Buffer.concat(readdirSync(fixtureDir).filter(name => name.endsWith('.transcript.jsonl')).sort().map(fixture)
    .map(data => data.at(-1) === 10 ? data : Buffer.concat([data, Buffer.from('\n')])));
  const parts: Buffer[] = [];
  for (let size = 0, n = 0; size < BIG_MIB * 1048576; n++) { const part = n % 24 === 23 ? long : every; parts.push(part); size += part.length; }
  const line = Buffer.from(long.toString('utf8').split('\n').find(text => text.length > TAIL_BYTES)! + '\n');
  return { small: turn, padded: long, big: Buffer.concat(parts), 'one-long-line': line, 'eight-long-lines': Buffer.concat(Array(8).fill(line)) };
}

function partEnv() {
  log('== env');
  const first = (script: string) => sh(script).stdout.trim().split('\n').filter(Boolean).join(' / ').slice(0, 160);
  console.log(`platform ${process.platform} ${process.arch}, node ${process.version}, uname ${first('uname -sr')}`);
  console.log(`/bin/sh: ${first('ls -l /bin/sh')} | ${first('/bin/sh --version 2>&1 || true')}`);
  console.log(`awk: ${first('command -v awk')} | ${first('awk --version 2>/dev/null </dev/null || awk -W version 2>/dev/null </dev/null || awk -V 2>&1 </dev/null; true')}`);
  for (const tool of ['mawk', 'gawk', 'nawk', 'busybox', 'sqlite3', 'python3', 'perl'])
    console.log(`${tool}: ${first(`command -v ${tool} || echo none`)}${tool === 'sqlite3' ? ` ${first('sqlite3 --version 2>/dev/null')}` : ''}`);
  console.log(`head: ${first('head --version 2>/dev/null | head -n 1; true') || 'BSD'} | cpus ${first('getconf _NPROCESSORS_ONLN')}`);
}

const transport = new Transport(undefined, {});
async function partSpawn() {
  log('== spawn: what a command costs before it does anything');
  const N = 40, avg = async (run: () => unknown) => { const t = performance.now(); for (let i = 0; i < N; i++) await run(); return (performance.now() - t) / N; };
  const empty = await avg(() => sh(':'));
  const ten = await avg(() => sh('/usr/bin/true; /usr/bin/true; /usr/bin/true; /usr/bin/true; /usr/bin/true; /usr/bin/true; /usr/bin/true; /usr/bin/true; /usr/bin/true; /usr/bin/true'));
  const subshells = await avg(() => sh('a=$(:); a=$(:); a=$(:); a=$(:); a=$(:); a=$(:); a=$(:); a=$(:); a=$(:); a=$(:)'));
  const viaTransport = await avg(() => transport.run(workspace, ':', { tag: 'probe.empty' }));
  console.log(`| empty /bin/sh -c : (spawnSync) | ${fmt(empty)} |`);
  console.log(`| one more external command (10 × /usr/bin/true, per command) | ${fmt((ten - empty) / 10)} |`);
  console.log(`| one more $(…) subshell (per subshell) | ${fmt((subshells - empty) / 10)} |`);
  console.log(`| Transport.run(':') (local: PATH and claude lookup first) | ${fmt(viaTransport)} |`);
}

/** Writes the sample files once (under files/). */
let written: { name: string; file: string; size: number; lastLine: number }[] | undefined;
function writeSamples() {
  if (written) return written;
  log('writing the sample files');
  written = Object.entries(sampleFiles()).map(([name, data]) => {
    const file = path.join(files, `${name}.jsonl`);
    writeFileSync(file, data);
    return { name, file, size: data.length, lastLine: data.lastIndexOf(10, data.length - 2) + 1 };
  });
  for (const item of written) console.log(`  ${item.name}: ${(item.size / 1048576).toFixed(2)} MiB, ${lineCount(readFileSync(item.file))} lines`);
  return written;
}
async function partAwk() {
  log(`== awk: each script alone over the sample files (median of ${REPEAT}; LC_ALL=C as on the target)`);
  const awks = ['awk', 'mawk', 'gawk', 'nawk'].filter((bin, i) => !i || sh(`command -v ${bin}`).status === 0);
  console.log('| file | MiB | awk | cat | index+state (linesBefore) | index only | state only | step ends (last 2 MiB) | step ends (whole) | turn index |');
  console.log('|---|---|---|---|---|---|---|---|---|---|');
  for (const { name, file, size, lastLine } of writeSamples()) {
    for (const bin of awks) {
      const awk = (vars: string, program: string, input = q(file)) => median(() => sh(`LC_ALL=C ${bin} ${vars} ${q(program)} ${input} >/dev/null`));
      const cat = await median(() => sh(`cat ${q(file)} >/dev/null`));
      const both = await median(() => sh(`f=${q(file)}\n${linesBefore(String(size)).replace(/LC_ALL=C awk/g, `LC_ALL=C ${bin}`)} >/dev/null`));
      const index = await awk(`-v limit=${size}`, AGY_INDEX_AWK), state = await awk(`-v limit=${size}`, AGY_STATE_AWK);
      const endsTail = await median(() => sh(`tail -c ${TAIL_BYTES} ${q(file)} | LC_ALL=C ${bin} -v EXTRA= ${q(STEP_ENDS_AWK)} >/dev/null`));
      const endsWhole = await awk('-v EXTRA=', STEP_ENDS_AWK);
      const inode = sh(`ls -di ${q(file)} | awk '{print $1}'`).stdout.trim();
      const turns = await median(() => sh(`HOME=${q(root)}; ${agyTurnIndexScript(q(file), { before: size, inode }, lastLine).replace(/LC_ALL=C awk/g, `LC_ALL=C ${bin}`)} >/dev/null`));
      console.log(`| ${name} | ${(size / 1048576).toFixed(2)} | ${bin} | ${[cat, both, index, state, endsTail, endsWhole, turns].map(fmt).join(' | ')} |`);
    }
    // What macOS targets run instead (AGY_LINES_BEFORE_PERL, STEP_ENDS_PERL), where there is Perl.
    if (sh('command -v perl').status !== 0) continue;
    const perl = (program: string, input: string) => median(() => sh(`${input} | PERL5OPT= LC_ALL=C perl -C0 -e ${q(program)} '' >/dev/null`));
    const both = await median(() => sh(`f=${q(file)}\n${linesBefore(String(size), true)} >/dev/null`));
    const endsTail = await perl(STEP_ENDS_PERL, `tail -c ${TAIL_BYTES} ${q(file)}`), endsWhole = await perl(STEP_ENDS_PERL, `cat ${q(file)}`);
    console.log(`| ${name} | ${(size / 1048576).toFixed(2)} | perl | — | ${fmt(both)} | — | — | ${fmt(endsTail)} | ${fmt(endsWhole)} | — |`);
  }
}

/** Where an awk pass spends its time: reading alone, each kind of call the line index makes, and other tools reading
 * the same bytes. */
async function partAwkCost() {
  log(`== awk cost: one pass over a file, piece by piece (median of ${REPEAT})`);
  const pieces: [string, string][] = [
    ['awk: read only (END { print NR })', `LC_ALL=C awk 'END { print NR }' F`],
    ['awk: read from a pipe', `cat F | LC_ALL=C awk 'END { print NR }'`],
    ['awk: read only, no LC_ALL', `awk 'END { print NR }' F`],
    ['awk: length($0)', `LC_ALL=C awk '{ n += length($0) } END { print n }' F`],
    ['awk: match step_index', `LC_ALL=C awk 'match($0, /"step_index":[0-9]+/) { n++ } END { print n }' F`],
    ['awk: match type', `LC_ALL=C awk 'match($0, /"type":"[A-Z_]+"/) { n++ } END { print n }' F`],
    ['awk: index tool_calls', `LC_ALL=C awk 'index($0, "\\"tool_calls\\":[") { n++ } END { print n }' F`],
    ['awk: substr of the line', `LC_ALL=C awk '{ n += length(substr($0, 2)) } END { print n }' F`],
    ['awk: AGY_INDEX_AWK', `LC_ALL=C awk -v limit= ${q(AGY_INDEX_AWK)} F`],
    ['wc -l', `wc -l < F`], ['grep -c ""', `LC_ALL=C grep -c '' F`], ['sed -n $=', `LC_ALL=C sed -n '$=' F`],
    ['perl: read only', `perl -ne 'END { print $. }' F`], ['cut -c 1-4096', `LC_ALL=C cut -c 1-4096 F | wc -c`],
    // The byte ranges a read takes (@N: the file's size less one).
    ['tail -c +2', `tail -c +2 F`], ['tail -c +2 | head -c', `tail -c +2 F | head -c @N`], ['head -c', `head -c @N F`],
    ['head -c | wc -c', `head -c @N F | wc -c`], ['tail -c 2 MiB', `tail -c 2097152 F`], ['dd bs=64k', `dd if=F bs=65536 2>/dev/null`],
    ['perl: bytes from an offset', `perl -e 'open(my $f, "<", $ARGV[0]) or exit 1; seek($f, 1, 0); my $n = $ARGV[1]; while ($n > 0 && (my $r = read($f, my $b, $n < 65536 ? $n : 65536))) { print $b; $n -= $r }' F @N`],
  ];
  const samples = writeSamples().filter(item => ['big', 'one-long-line', 'eight-long-lines'].includes(item.name));
  console.log(`| piece | ${samples.map(item => `${item.name} (${(item.size / 1048576).toFixed(1)} MiB)`).join(' | ')} |`);
  console.log(`|---|${samples.map(() => '---|').join('')}`);
  for (const [label, script] of pieces) {
    const cells: string[] = [];
    for (const { file, size } of samples) cells.push(fmt(await median(() => sh(script.replaceAll(' F', ` ${q(file)}`).replaceAll('@N', String(size - 1)) + ' >/dev/null'))));
    console.log(`| ${label} | ${cells.join(' | ')} |`);
  }
}

/** `run`'s wall time and the target commands it ran (how many, and their part of the time). */
async function metered(run: () => Promise<unknown>) {
  const n = meter.n, ms = meter.ms, t = performance.now();
  await run();
  return { ms: performance.now() - t, commands: meter.n - n, commandMs: meter.ms - ms };
}
const cell = (item: { ms: number; commands: number; commandMs: number }) => `${fmt(item.ms)} (${item.commands} cmd, ${fmt(item.commandMs)} in them)`;
async function partReads() {
  log(`== reads through AgyBackend (local Transport, scanner ${SCANNER}; median of ${REPEAT})`);
  const backend = new AgyBackend(transport, () => 'true');
  const line = Buffer.from(fixture('steps-turn.transcript.jsonl').toString('utf8').split('\n').find(text => text.length > 800 && text.length < 2000)! + '\n');
  console.log('| file | MiB | first read | poll, nothing new | poll, one line (~1 KiB) new | older page 0.25 MiB | older page 3 MiB |');
  console.log('|---|---|---|---|---|---|---|');
  for (const { name, file, size } of writeSamples().filter(item => ['small', 'padded', 'big'].includes(item.name))) {
    writeFileSync(transcript, readFileSync(file));
    const runs: Record<string, Awaited<ReturnType<typeof metered>>[]> = { first: [], idle: [], line: [], page: [], page3: [] };
    let cursor: HistoryCursor | undefined;
    for (let i = 0; i < REPEAT; i++) {
      writeFileSync(transcript, readFileSync(file));
      backend.resetRead(workspace.id, conversation);
      runs.first.push(await metered(async () => { cursor = (await backend.readSession(workspace, conversation)).olderCursor; }));
      runs.idle.push(await metered(() => backend.readSession(workspace, conversation)));
      appendFileSync(transcript, line);
      runs.line.push(await metered(() => backend.readSession(workspace, conversation)));
      if (cursor) runs.page.push(await metered(() => backend.readOlderHistory(workspace, conversation, cursor!, 0.25)));
      if (cursor) runs.page3.push(await metered(() => backend.readOlderHistory(workspace, conversation, cursor!, 3)));
    }
    const mid = (list: typeof runs.first) => list.length ? cell(list.sort((a, b) => a.ms - b.ms)[Math.floor(list.length / 2)]) : '—';
    console.log(`| ${name} | ${(size / 1048576).toFixed(2)} | ${mid(runs.first)} | ${mid(runs.idle)} | ${mid(runs.line)} | ${mid(runs.page)} | ${mid(runs.page3)} |`);
  }
}

async function partSqlite() {
  log(`== sqlite: agy's conversation database (step end times), median of ${REPEAT}`);
  const rows = JSON.parse(readFileSync(new URL('truncated.steps.json', fixtureDir), 'utf8')) as { idx: number; m: string; p: string }[];
  const COUNT = 4000, sql = ['create table steps (idx integer, step_type integer not null default 0, status integer not null default 0, metadata blob, step_payload blob, primary key (idx));',
    'begin;', ...Array.from({ length: COUNT }, (_, i) => { const row = rows[i % rows.length];
      return `insert into steps (idx, metadata, step_payload) values (${i}, x'${row.m}', ${row.p && i % 50 === 0 ? `x'${row.p}'` : 'null'});`; }), 'commit;'].join('\n');
  const db = path.join(root, '.gemini', 'antigravity-cli', 'conversations', `${conversation}.db`);
  mkdirSync(path.dirname(db), { recursive: true });
  const sqlite = sh('command -v sqlite3').status === 0;
  const made = sqlite ? spawnSync('sqlite3', [db], { input: sql }) : spawnSync('python3', ['-c', 'import sqlite3, sys\nc = sqlite3.connect(sys.argv[1]); c.executescript(sys.stdin.read()); c.commit()', db], { input: sql });
  if (made.status !== 0) { console.log(`no database: ${made.stderr}`); return; }
  console.log(`${COUNT} rows, ${(statSync(db).size / 1048576).toFixed(1)} MiB, through ${sqlite ? 'sqlite3' : 'python3 (no sqlite3 here)'}`);
  const query = (n: number) => `select idx, hex(metadata) as m from steps where idx in (${Array.from({ length: n }, (_, i) => i * 7 % COUNT).join(',')})`;
  const empty = await median(() => transport.run(workspace, ':', { tag: 'probe.empty' }));
  for (const n of [1, 50, 2000]) {
    const one = await median(() => transport.run(workspace, agySqliteScript(agyDatabasePath(conversation), q(query(n))), { tag: 'probe.sqlite' }));
    console.log(`| ${n} rows asked (agySqliteScript, Transport.run) | ${fmt(one)} | less an empty command: ${fmt(one - empty)} |`);
  }
  // A poll with the database there: its step-ends query runs for the replies the lines read end.
  const backend = new AgyBackend(transport, () => 'true'), padded = writeSamples().find(item => item.name === 'padded')!;
  const first = await median(async () => { writeFileSync(transcript, readFileSync(padded.file)); backend.resetRead(workspace.id, conversation); await backend.readSession(workspace, conversation); });
  console.log(`| first read of the padded file with the database there | ${fmt(first)} |`);
  rmSync(db);
}

// The read-modes test's reads (tests/agy-read-modes.test.ts, without its comparisons): the same polls and pages.
type Reader = { backend: AgyBackend; transport: Transport };
const ingest = (display: MessageDisplay, result: Awaited<ReturnType<AgyBackend['readSession']>>) =>
  display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
async function retried<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await read(); } catch (error) { if (attempt > 3 || !/connection/i.test(String(error))) throw error; }
  }
}
async function atOnce({ backend }: Reader, data: Buffer) {
  backend.resetRead(workspace.id, conversation);
  writeFileSync(transcript, data);
  ingest(new MessageDisplay(conversation), await backend.readSession(workspace, conversation));
}
async function live({ backend }: Reader, data: Buffer, step: number) {
  backend.resetRead(workspace.id, conversation);
  writeFileSync(transcript, '');
  const display = new MessageDisplay(conversation), poll = () => retried(() => backend.readSession(workspace, conversation));
  for (let at = 0; at < data.length; at += step) { appendFileSync(transcript, data.subarray(at, at + step)); ingest(display, await poll()); }
  for (let result = await poll(); ; result = await poll()) { ingest(display, result); if (!result.hasMore) break; }
}
async function readHistory({ backend }: Reader, display: MessageDisplay, older: { cursor?: HistoryCursor }, requireNewTurn: boolean) {
  let repairStep = 0, extending = false;
  for (;;) {
    const cursor = older.cursor!, size = requireNewTurn ? 0.25 : Math.min(16, 0.25 * 4 ** repairStep++);
    const page = await retried(() => backend.readOlderHistory(workspace, conversation, cursor, size));
    for (const part of !requireNewTurn || extending ? repairSlices(page, older.cursor!, conversation) : [page]) {
      const next = part.olderCursor, complete = display.prependJsonl(part.jsonl, !!next, true, requireNewTurn, part.sourceSessionId);
      older.cursor = next;
      if (!next || complete) return;
      extending = true;
    }
  }
}
async function fromEnd(reader: Reader, data: Buffer) {
  reader.backend.resetRead(workspace.id, conversation);
  writeFileSync(transcript, data);
  const display = new MessageDisplay(conversation), first = await retried(() => reader.backend.readSession(workspace, conversation));
  ingest(display, first);
  const older = { cursor: first.olderCursor };
  if (!display.answeredHistoryHead) await readHistory(reader, display, older, false);
  while (older.cursor) await readHistory(reader, display, older, true);
  const { size, ino } = statSync(transcript);
  await retried(() => reader.backend.readOlderHistory(workspace, conversation, { before: size, inode: String(ino), size }, 16));
}
function lossy(inner: Transport): Transport {
  let calls = 0;
  return new Proxy(inner, { get: (target, key) => key === 'run' ? async (...call: Parameters<Transport['run']>) => {
    const result = await target.run(...call);
    if (/^agy\.(poll|older)$/.test(call[2]?.tag ?? '') && ++calls % 7 === 0) throw new Error('Connection to the host lost (simulated)');
    return result;
  } : Reflect.get(target, key) });
}

async function partReplay() {
  log(`== replay of the read-modes test's first case: ${fixtures.length} samples, scanner ${SCANNER}`);
  const modes = ['at once', 'live 1499', 'live 997 lossy', 'from end ×12', 'live long line'] as const;
  const totals = new Map<string, { ms: number; commands: number; commandMs: number }>(modes.map(mode => [mode, { ms: 0, commands: 0, commandMs: 0 }]));
  const tags = new Map(meter.tags), wall = performance.now(), before = { n: meter.n, ms: meter.ms };
  console.log(`| sample | KiB | lines | ${modes.join(' | ')} | all |`);
  console.log(`|---|---|---|${modes.map(() => '---|').join('')}---|`);
  for (const name of fixtures) {
    const data = fixture(name), count = lineCount(data), plain = new Transport(undefined, {}), other = new Transport(undefined, {});
    const env: Reader = { transport: plain, backend: new AgyBackend(plain, () => 'true') }, lost: Reader = { transport: other, backend: new AgyBackend(lossy(other), () => 'true') };
    const row = new Map<string, Awaited<ReturnType<typeof metered>>>();
    const add = (mode: string, item: Awaited<ReturnType<typeof metered>>) => {
      const sum = row.get(mode) ?? { ms: 0, commands: 0, commandMs: 0 };
      row.set(mode, { ms: sum.ms + item.ms, commands: sum.commands + item.commands, commandMs: sum.commandMs + item.commandMs });
    };
    add('at once', await metered(() => atOnce(env, data)));
    add('live 1499', await metered(() => live(env, data, 1499)));
    add('live 997 lossy', await metered(() => live(lost, data, 997)));
    for (const line of new Set(Array.from({ length: 12 }, (_, at) => Math.round(at * (count - 1) / 11)))) {
      const long = padded(data, line);
      add('from end ×12', await metered(() => fromEnd(line % 2 ? lost : env, long)));
      if (line === Math.round(5 * (count - 1) / 11)) add('live long line', await metered(() => live(env, long, 1_500_001)));
    }
    await plain.dispose(); await other.dispose();
    let all = 0;
    for (const [mode, item] of row) { all += item.ms; const sum = totals.get(mode)!; sum.ms += item.ms; sum.commands += item.commands; sum.commandMs += item.commandMs; }
    console.log(`| ${name.replace('.transcript.jsonl', '')} | ${(data.length / 1024).toFixed(0)} | ${count} | ${modes.map(mode => row.has(mode) ? `${fmt(row.get(mode)!.ms)} / ${row.get(mode)!.commands}` : '—').join(' | ')} | ${fmt(all)} |`);
  }
  console.log(`| **all** | | | ${modes.map(mode => `${fmt(totals.get(mode)!.ms)} / ${totals.get(mode)!.commands}`).join(' | ')} | ${fmt(performance.now() - wall)} |`);
  console.log(`(each cell: wall time / target commands) ${meter.n - before.n} commands, ${fmt(meter.ms - before.ms)} of ${fmt(performance.now() - wall)} in them`);
  for (const [tag, item] of meter.tags) {
    const earlier = tags.get(tag) ?? { n: 0, ms: 0 }, n = item.n - earlier.n, ms = item.ms - earlier.ms;
    if (n) console.log(`  ${tag}: ${n} commands, ${fmt(ms)}, ${fmt(ms / n)} each`);
  }
}

try {
  if (PARTS.has('env')) partEnv();
  if (PARTS.has('spawn')) await partSpawn();
  if (PARTS.has('awk')) await partAwk();
  if (PARTS.has('awk-cost')) await partAwkCost();
  if (PARTS.has('reads')) await partReads();
  if (PARTS.has('sqlite')) await partSqlite();
  if (PARTS.has('replay')) await partReplay();
  log('done');
} finally {
  await transport.dispose();
  rmSync(root, { recursive: true, force: true });
}
