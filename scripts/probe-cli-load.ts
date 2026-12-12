// npx tsx scripts/probe-cli-load.ts [--turns 300] [--image-mib 2] [--latency 250] [--output dir]
// A measurement, not a test (in no suite): what reading a long saved conversation costs in Lectern's backend, the same
// history for each CLI (Claude Code's JSONL, Antigravity CLI's transcript.jsonl, Codex CLI's rollouts): `--turns`
// turns of the same prompt and Markdown reply, a compaction every 100, a pasted image of `--image-mib` every 25
// prompts (Claude Code and Codex keep it in the record as base64; Antigravity CLI keeps the file's path only). Codex's
// is also rewound (a second file) and forked (a third), its oldest file .zst (scripts/codex-matrix/big-history.mjs).
// For each: the first read (a fresh reader), every older page back to the start (3 MiB pages, as the app's default),
// the turn rail's scan of what the first read left out, and an idle poll (nothing new); time, the target commands and
// the bytes they returned, the CPU of the target's commands (Linux: this process's waited-for children) and of this
// process (decoding, translating). Then the first read again with every target command `--latency` ms late, as over
// SSH. No CLI runs (no pane); no network. report.json and report.md in --output.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Backend, projectSlug } from '../src/backend';
import { Transport, type CommandOptions } from '../src/backend/transport';
import type { HistoryCursor } from '../src/backend/transcript-pages';
import { MessageDisplay } from '../src/core/message-display';
import type { Workspace } from '../src/shared/types';
import { bigPrompt, bigReply, noisePng, writeBigHistory } from './codex-matrix/big-history.mjs';

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const TURNS = Number(option('--turns', '300')), IMAGE = Math.round(Number(option('--image-mib', '2')) * 1024 * 1024), LATENCY = Number(option('--latency', '250'));
const output = path.resolve(option('--output', path.join('test-results', 'cli-load-probe')));
const started = Date.now();
const log = (line: string) => console.log(`[${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s] ${line}`);
const compacted = (i: number) => i > 0 && i % 100 === 0, imaged = (i: number) => i % 25 === 0 && !compacted(i);

/** Children's CPU (ms) this process waited for: the target's commands when the machine is this one (Linux). */
function childCpu(): number {
  try { const fields = readFileSync('/proc/self/stat', 'utf8').split(') ')[1].split(' '); return (Number(fields[14]) + Number(fields[15])) * 10; } catch { return NaN; }
}
/** Every Transport.run: commands, bytes back, bytes sent; and an optional delay first. */
const meter = { commands: 0, down: 0, up: 0, delay: 0 };
const run = Transport.prototype.run;
Transport.prototype.run = async function (this: Transport, workspace: Workspace, script: string, options: CommandOptions = {}) {
  if (meter.delay) await new Promise(resolve => setTimeout(resolve, meter.delay));
  meter.commands++; meter.up += Buffer.byteLength(script) + (options.input ? Buffer.byteLength(options.input) : 0);
  const result = await run.call(this, workspace, script, options);
  meter.down += result.stdout.length;
  return result;
};
interface Sample { ms: number; commands: number; downKiB: number; targetCpuMs: number; localCpuMs: number }
async function measure(work: () => Promise<unknown>): Promise<Sample> {
  const before = { ...meter }, cpu = process.cpuUsage(), children = childCpu(), at = performance.now();
  await work();
  const used = process.cpuUsage(cpu);
  return { ms: Math.round(performance.now() - at), commands: meter.commands - before.commands, downKiB: Math.round((meter.down - before.down) / 1024),
    targetCpuMs: Math.round(childCpu() - children), localCpuMs: Math.round((used.user + used.system) / 1000) };
}
const median = (samples: Sample[]) => Object.fromEntries((Object.keys(samples[0]) as (keyof Sample)[]).map(key => [key, [...samples].sort((a, b) => a[key] - b[key])[Math.floor(samples.length / 2)][key]])) as unknown as Sample;

/** Claude Code's JSONL: user and assistant records on one parent chain, an image block in a prompt, a compaction's boundary and summary. */
function claudeHistory(file: string, sessionId: string, cwd: string) {
  const lines: string[] = [];
  let parentUuid: string | null = null;
  const add = (record: Record<string, unknown>) => { const uuid = randomUUID(); lines.push(JSON.stringify({ uuid, parentUuid, sessionId, cwd, timestamp: new Date(Date.UTC(2026, 11, 1, 8) + lines.length * 30_000).toISOString(), ...record })); parentUuid = uuid; return uuid; };
  for (let i = 0; i < TURNS; i++) {
    if (compacted(i)) {
      const tail = parentUuid;
      parentUuid = null;
      add({ type: 'system', subtype: 'compact_boundary', logicalParentUuid: tail, compactMetadata: { trigger: 'manual', preTokens: 120_000 } });
      add({ type: 'user', isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'Summary of the conversation so far.' } });
      continue;
    }
    const text = bigPrompt(i);
    add({ type: 'user', message: { role: 'user', content: imaged(i) ? [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: noisePng(IMAGE, i + 1).toString('base64') } }, { type: 'text', text }] : text } });
    add({ type: 'assistant', message: { id: `msg_${i}`, role: 'assistant', model: 'claude-fake', content: [{ type: 'text', text: bigReply(i) }], stop_reason: 'end_turn' } });
    add({ type: 'system', subtype: 'turn_duration', durationMs: 1500 + i });
  }
  writeFileSync(file, lines.join('\n') + '\n');
}
/** Antigravity CLI's transcript.jsonl: a step a line (as scripts/agy-transcript-e2e.mjs writes them). */
function agyHistory(file: string) {
  const lines: string[] = [];
  let index = 0;
  const time = () => new Date(Date.UTC(2026, 11, 1, 8) + lines.length * 2000).toISOString().replace(/\.\d+Z$/, 'Z');
  const push = (head: object, body: object) => lines.push(JSON.stringify({ step_index: index++, ...head, created_at: time(), ...body }));
  const model = { model: 'gemini-fake', input_tokens: 12000, cache_read_tokens: 0, output_tokens: 5 };
  for (let i = 0; i < TURNS; i++) {
    if (compacted(i)) { push({ source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE' }, { content: '<USER_REQUEST>\n/compact\n</USER_REQUEST>' });
      push({ source: 'SYSTEM', type: 'CHECKPOINT', status: 'DONE' }, { ...model, content: '# Resuming from a compaction\n\nSummary.' }); continue; }
    push({ source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE' }, { content: `<USER_REQUEST>\n${bigPrompt(i)}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: ${time()}.\n</ADDITIONAL_METADATA>`,
      ...(imaged(i) && { media: [{ uri: `/tmp/agy-shot-${i}.png`, mime_type: 'image/png' }] }) });
    push({ source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE' }, { ...model, content: bigReply(i) });
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, lines.join('\n') + '\n');
}

const root = mkdtempSync('/tmp/lectern-cli-load-');
const report: Record<string, unknown> = { turns: TURNS, imageBytes: IMAGE, latencyMs: LATENCY, platform: process.platform };
try {
  const work = path.join(root, 'project');
  mkdirSync(work, { recursive: true });
  const cases: { cli: 'claude' | 'agy' | 'codex'; label: string; sessionId: string; bytes: number; env: Record<string, string> }[] = [];
  {
    const config = path.join(root, 'claude'), id = randomUUID(), dir = path.join(config, 'projects', projectSlug(work));
    mkdirSync(dir, { recursive: true });
    claudeHistory(path.join(dir, `${id}.jsonl`), id, work);
    cases.push({ cli: 'claude', label: 'Claude Code', sessionId: id, bytes: readFileSync(path.join(dir, `${id}.jsonl`)).length, env: { CLAUDE_CONFIG_DIR: config } });
  }
  {
    const home = path.join(root, 'agy-home'), id = randomUUID(), file = path.join(home, '.gemini', 'antigravity-cli', 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
    agyHistory(file);
    cases.push({ cli: 'agy', label: 'Antigravity CLI', sessionId: id, bytes: readFileSync(file).length, env: { HOME: home } });
  }
  for (const [variant, extra] of [['one file', {}], ['rewound, forked, .zst', { rewindAt: TURNS - 50, fork: true, zst: true }]] as const) {
    const home = path.join(root, `codex-${variant.length}`), thread = `01a26aff-0000-7000-8000-00000000000${variant.length % 10}`;
    const history = writeBigHistory({ codexHome: home, thread, cwd: work, turns: TURNS, compactEvery: 100, imageEvery: 25, imageBytes: IMAGE, ...extra });
    cases.push({ cli: 'codex', label: `Codex CLI (${variant})`, sessionId: history.fork ?? thread, bytes: history.files.reduce((sum, file) => sum + readFileSync(file).length, 0), env: { CODEX_HOME: home } });
  }
  const results: Record<string, unknown>[] = [];
  for (const entry of cases) {
    const saved = Object.fromEntries(Object.keys(entry.env).map(key => [key, process.env[key]]));
    Object.assign(process.env, entry.env);
    const backend = new Backend({ tmuxSocket: `cli-load-${process.pid}`, claudeCommand: 'false', agyCommand: 'agy', codexCommand: 'codex' });
    const workspace: Workspace = { id: `load-${entry.cli}-${results.length}`, name: 'project', kind: 'local', cwd: work, ...(entry.cli !== 'claude' && { agent: entry.cli }) };
    try {
      log(`${entry.label}: ${(entry.bytes / 1024 / 1024).toFixed(1)} MiB`);
      // The first read, five times with a fresh reader each.
      const firsts: Sample[] = [];
      let first: Awaited<ReturnType<Backend['readSession']>> | undefined;
      // As the controller reads (tail first), on until the read has nothing more (a long record comes in parts).
      const read = () => backend.readSession(workspace, entry.sessionId, false, [], true);
      const readAll = async () => {
        const result = await read(), parts = [result.jsonl];
        for (let next = result; next.hasMore;) { next = await read(); parts.push(next.jsonl); }
        return { ...result, jsonl: Buffer.concat(parts) };
      };
      for (let i = 0; i < 5; i++) { backend.resetRead(workspace.id, entry.sessionId); firsts.push(await measure(async () => { first = await readAll(); })); }
      const display = new MessageDisplay(entry.sessionId);
      display.ingestJsonl(first!.jsonl, true, !!first!.olderCursor);
      const firstTurns = display.getMessages().filter(message => message.role === 'user').length;
      // The rail's scan of the turns before the first read.
      // The record the oldest one read hangs off (the controller's TranscriptStore.unreadAncestor, near enough here).
      const tip = first!.jsonl.toString('utf8').split('\n').map(line => { try { return JSON.parse(line) as { parentUuid?: string | null }; } catch { return undefined; } })
        .find(record => record && 'parentUuid' in record)?.parentUuid ?? undefined;
      let scanned = 0;
      const scan = first!.olderCursor && tip ? await measure(async () => { scanned = (await backend.turnIndex(workspace, entry.sessionId, first!.olderCursor!, tip)).entries.length; }) : undefined;
      // Every older page.
      let pages = 0;
      const older = await measure(async () => {
        for (let cursor: HistoryCursor | undefined = first!.olderCursor; cursor; pages++) cursor = (await backend.readOlderHistory(workspace, entry.sessionId, cursor, 3)).olderCursor;
      });
      // Idle polls: nothing new.
      const polls: Sample[] = [];
      for (let i = 0; i < 20; i++) polls.push(await measure(read));
      // The first read over a slow link.
      meter.delay = LATENCY;
      backend.resetRead(workspace.id, entry.sessionId);
      const slow = await measure(readAll);
      meter.delay = 0;
      const row = { cli: entry.label, mib: +(entry.bytes / 1024 / 1024).toFixed(1), first: median(firsts), firstTurns, firstKiB: Math.round(first!.jsonl.length / 1024),
        scan, scanned, older, pages, poll: median(polls), slowFirst: slow };
      results.push(row);
      log(JSON.stringify(row));
    } finally {
      await backend.dispose();
      for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
  report.results = results;
  mkdirSync(output, { recursive: true });
  writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  const cell = (sample: Sample | undefined) => sample ? `${sample.ms} ms · ${sample.commands} 条 · ${sample.downKiB} KiB · 目标 CPU ${sample.targetCpuMs} ms · 本机 CPU ${sample.localCpuMs} ms` : '—';
  const table = ['| CLI | 大小 | 首读（中位数） | 首屏轮数 | 轮次扫描 | 往上翻到开头 | 空闲轮询（中位数） | 首读，每条命令 +' + LATENCY + ' ms |', '|---|---|---|---|---|---|---|---|',
    ...results.map(row => { const r = row as { cli: string; mib: number; first: Sample; firstTurns: number; scan?: Sample; scanned: number; older: Sample; pages: number; poll: Sample; slowFirst: Sample };
      return `| ${r.cli} | ${r.mib} MiB | ${cell(r.first)} | ${r.firstTurns} | ${cell(r.scan)}（${r.scanned} 轮） | ${cell(r.older)}（${r.pages} 页） | ${cell(r.poll)} | ${r.slowFirst.ms} ms（${r.slowFirst.commands} 条） |`; })];
  writeFileSync(path.join(output, 'report.md'), table.join('\n') + '\n');
  console.log(table.join('\n'));
} finally {
  rmSync(root, { recursive: true, force: true });
}
