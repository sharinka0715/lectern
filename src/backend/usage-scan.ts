import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import type { UsageCli, UsageRequest } from '../shared/usage';
import { quoteShell as q, type Transport, validateWorkspace } from './transport';
import type { HistoryTarget, Workspace } from '../shared/types';
import { agySqliteScript, AGY_DIR } from '../agy/discovery';

/**
 * Token usage of each CLI's model requests, read on the target machine without bringing its conversations over.
 *
 * Two commands per CLI: the list of its transcripts (inode and size), then, for the files that grew or are new, POSIX
 * awk (LC_ALL=C) over the new bytes only, printing one line per request:
 *   R <id> <time> <model> <uncached input> <cache write> <of which 1 hour> <cache read> <output> <of which reasoning>
 * and, at the end of each file, how far it got and what the next read needs to go on:
 *   E <bytes read> <folder> <state>
 * The last line of the bytes is taken only if it is complete; otherwise the next read starts at it. A compressed file
 * (Codex's `.jsonl.zst`) is read whole, once.
 *
 * The awk does not parse JSON: keys are found by their quoted names. Text in a record is JSON-escaped, so a quoted key
 * can only be a key; where tool inputs (raw objects) could hold the same key, the record's order says which one is
 * meant (see each program).
 *
 * - Claude Code (`${CLAUDE_CONFIG_DIR:-~/.claude}/projects`): every request is an assistant record with
 *   `message.usage`. A reply with several content blocks is written as several records with the same `message.id`
 *   and usage (tests/fixtures: background-count-*, subagent-shells-*), and a resumed copy repeats earlier records in
 *   another file: the id tells them apart across the machine's files (the service counts each once). The usage is the
 *   record's last `"usage":{` (tool inputs come before it in the message), time and folder its last
 *   `"timestamp"`/`"cwd"` (top-level keys follow the message), id and model the first ones in the message.
 * - Codex (`${CODEX_HOME:-~/.codex}/sessions`, `archived_sessions`): every request writes an event `token_count` whose
 *   `last_token_usage` is that request (its `input_tokens` include the cached part, which is taken out) and
 *   `total_token_usage` the thread's sum; Codex writes the same figures again (quota refreshes), so a line counts only
 *   when the sum moved. The model is the latest `turn_context`'s; a subagent's thread names its parent in
 *   `session_meta`. Forks and rewinds reference the earlier file instead of copying it; a file compressed after a week
 *   (`.zst`) keeps its ordinals, so `<rollout>:<ordinal>` is the request's id in either form.
 * - Antigravity (`~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`): each model step
 *   (`PLANNER_RESPONSE`) and compaction (`CHECKPOINT`, no model of its own: the last one) has its tokens on the line,
 *   `input_tokens` including `cache_read_tokens`, before its content. Rewinds reuse step numbers, so the id is the
 *   line's byte offset.
 */
const AWK_HELPERS = `
function str(s, name,   i, v) {
  i = index(s, "\\"" name "\\":\\""); if (!i) return ""
  v = substr(s, i + length(name) + 4, 300); i = index(v, "\\""); return i ? substr(v, 1, i - 1) : ""
}
function num(s, name,   i, v) {
  i = index(s, "\\"" name "\\":"); if (!i) return 0
  v = substr(s, i + length(name) + 3, 24); if (v !~ /^[0-9]/) return 0
  sub(/[^0-9].*$/, "", v); return v + 0
}
function lastAt(s, pat,   i, at) { at = 0; while ((i = index(substr(s, at + 1), pat)) > 0) at += i; return at }
function row(id, ts, model, input, write, hour, read, out, reasoning) {
  if (input < 0) input = 0
  return sprintf("R\\t%s\\t%s\\t%s\\t%.0f\\t%.0f\\t%.0f\\t%.0f\\t%.0f\\t%.0f\\n", id, ts, model, input, write, hour, read, out, reasoning)
}
# A line's request is printed once the next line shows it complete (END for the last one).
{ start = sum; sum += length($0) + 1; if (pending != "") { printf "%s", pending; pending = "" }; keep() }
`;
/** END for every program: the bytes end with a newline exactly when the lines account for all of them (a whole
 * compressed file: WANT -1). An unfinished last line is left, with the state from before it. */
const AWK_END = `
END {
  done = (WANT < 0 || sum == WANT)
  if (done && pending != "") printf "%s", pending
  if (!done) restore()
  printf "E\\t%.0f\\t%s\\t%s\\n", done ? sum : start, cwd, state()
}`;

export const USAGE_AWK = AWK_HELPERS + `
function keep() {}
function restore() {}
function state() { return "" }
{
  if (!index($0, "\\"type\\":\\"assistant\\"") || !(u = lastAt($0, "\\"usage\\":{")) || !(m = index($0, "\\"message\\":{"))) next
  msg = substr($0, m, 400); id = str(msg, "id"); if (id == "") id = str($0, "requestId")
  if (id == "" || (id in seen)) next
  usage = substr($0, u, 2000)
  i = num(usage, "input_tokens"); cw = num(usage, "cache_creation_input_tokens"); cr = num(usage, "cache_read_input_tokens")
  o = num(usage, "output_tokens"); if (i + cw + cr + o == 0) next
  t = lastAt($0, "\\"timestamp\\":\\""); ts = t ? str(substr($0, t, 80), "timestamp") : ""
  c = lastAt($0, "\\"cwd\\":\\""); if (c) cwd = str(substr($0, c, 4200), "cwd")
  seen[id] = 1
  pending = row(id, ts, str(msg, "model"), i, cw, num(usage, "ephemeral_1h_input_tokens"), cr, o, num(usage, "thinking_tokens"))
}` + AWK_END;

/** STATE is `model|thread sum|parent thread` as the last read left it. */
export const CODEX_USAGE_AWK = AWK_HELPERS + `
function keep() { k_model = model; k_last = last; k_parent = parent; k_cwd = cwd }
function restore() { model = k_model; last = k_last; parent = k_parent; cwd = k_cwd }
function state() { return model "|" last "|" parent }
BEGIN { n = split(STATE, s, "|"); model = s[1]; last = (n > 1 && s[2] != "") ? s[2] + 0 : -1; parent = s[3] }
index($0, "\\"type\\":\\"session_meta\\"") {
  if (cwd == "") cwd = str($0, "cwd")
  p = str($0, "parent_thread_id"); if (p != "") parent = p
  next
}
index($0, "\\"type\\":\\"turn_context\\"") {
  v = str($0, "model"); if (v != "") model = v
  if (cwd == "") cwd = str($0, "cwd")
  next
}
index($0, "\\"type\\":\\"token_count\\"") && (i = index($0, "\\"last_token_usage\\":{")) {
  t = index($0, "\\"total_token_usage\\":{"); total = t ? num(substr($0, t, 400), "total_tokens") : -1
  if (total >= 0 && total == last) next
  if (total >= 0) last = total
  u = substr($0, i, 400)
  input = num(u, "input_tokens"); cr = num(u, "cached_input_tokens"); cw = num(u, "cache_write_input_tokens"); o = num(u, "output_tokens")
  if (input + o == 0) next
  pending = row(FILE ":" num($0, "ordinal"), str($0, "timestamp"), model, input - cr - cw, cw, 0, cr, o, num(u, "reasoning_output_tokens"))
}` + AWK_END;

/** STATE is the model of the last model step (a compaction has none of its own). BASE: where these bytes start. */
export const AGY_USAGE_AWK = AWK_HELPERS + `
function keep() { k_model = model }
function restore() { model = k_model }
function state() { return model }
BEGIN { model = STATE }
index($0, "\\"input_tokens\\":") && (index($0, "\\"type\\":\\"PLANNER_RESPONSE\\"") || index($0, "\\"type\\":\\"CHECKPOINT\\"")) {
  v = str($0, "model"); if (v != "") model = v
  input = num($0, "input_tokens"); cr = num($0, "cache_read_tokens"); o = num($0, "output_tokens")
  if (input + o == 0) next
  pending = row(FILE ":" sprintf("%.0f", BASE + start), str($0, "created_at"), model, input - cr, 0, 0, cr, o, 0)
}` + AWK_END;

/** A transcript as the list gives it, by its path under the CLI's folder (`./…`). */
export interface UsageFileStat { path: string; inode: string; size: number }
/** What a CLI's own index says of a transcript (Antigravity's summaries: its folder and the conversation that started
 * it, which its transcript does not say). */
export interface UsageFileMeta { cwd?: string; parent?: string }
export interface UsageListing { config: string; files: UsageFileStat[]; meta?: Record<string, UsageFileMeta> }
/** What a read of a file's new bytes found: its requests, how far it got (the next read starts there), its folder
 * and what the next read needs to go on (`state`). */
export interface UsageFileRead { path: string; missing?: boolean; unreadable?: boolean; consumed: number; cwd: string; state: string; requests: UsageRequest[] }
export interface UsageReadPlan { path: string; offset: number; size: number; state?: string }

interface UsageSource {
  root: string;
  /** find's start points and tests, from the root. */
  find: string;
  path: RegExp;
  awk: string;
  /** The awk's FILE: the part of the path that names the file in a request's id. */
  fileId(path: string): string;
}
const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const CODEX_FILE = /(?:^|\/)rollout-[0-9T:-]+-([0-9a-fA-F-]{36})(?:_([0-9a-fA-F-]{36}))?\.jsonl(?:\.zst)?$/;
const SOURCES: Record<UsageCli, UsageSource> = {
  claude: {
    root: '"${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects"',
    find: `. -maxdepth 4 -type f -name '*.jsonl'`,
    path: new RegExp(`^\\./[A-Za-z0-9._-]+/(?:${UUID}\\.jsonl|${UUID}/subagents/agent-[A-Za-z0-9_-]+\\.jsonl)$`),
    awk: USAGE_AWK,
    fileId: path => path,
  },
  codex: {
    root: '"${CODEX_HOME:-$HOME/.codex}"',
    find: `./sessions ./archived_sessions -maxdepth 4 -type f \\( -name 'rollout-*.jsonl' -o -name 'rollout-*.jsonl.zst' \\)`,
    path: /^\.\/(?:sessions\/\d{4}\/\d{2}\/\d{2}|archived_sessions)\/rollout-[0-9T:-]+-[0-9a-fA-F-]{36}(?:_[0-9a-fA-F-]{36})?\.jsonl(?:\.zst)?$/,
    awk: CODEX_USAGE_AWK,
    fileId: path => path.split('/').pop()!.replace(/\.jsonl(?:\.zst)?$/, ''),
  },
  agy: {
    root: '"$HOME/.gemini/antigravity-cli/brain"',
    find: `. -maxdepth 4 -type f -path './*/.system_generated/logs/transcript.jsonl'`,
    path: new RegExp(`^\\./${UUID}/\\.system_generated/logs/transcript\\.jsonl$`),
    awk: AGY_USAGE_AWK,
    fileId: path => path.split('/')[1],
  },
};

export const compressed = (path: string) => path.endsWith('.zst');
const SAFE = /^[^\t\n]*$/;
/** What may go to the awk as STATE: the CLI's own names, numbers and ids. */
const STATE = /^[A-Za-z0-9 ._:/()|+@-]{0,300}$/;

/** The conversation a transcript belongs to (a subagent's: the one that started it, as far as its path or state says). */
export function usageSession(cli: UsageCli, file: string, state = '', parent?: string): string {
  if (parent) return parent;
  if (cli === 'codex') {
    const parent = state.split('|')[2];
    return parent || CODEX_FILE.exec(file)?.[1] || file;
  }
  if (cli === 'agy') return file.split('/')[1] ?? file;
  const parts = file.split('/');
  return parts.length === 3 ? parts[2].replace(/\.jsonl$/, '') : parts[2];
}

function workspaceFor(target: HistoryTarget): Workspace {
  return validateWorkspace({ id: 'usage-scan', name: 'Usage scan', cwd: '~', kind: target.kind, host: target.host, port: target.port });
}
const unpack = promisify(gunzip);
/** Over SSH the output is gzipped where the target has gzip (as the history scan does). */
async function runPacked(transport: Transport, target: HistoryTarget, script: string, tag: string, maxBytes: number, timeoutMs: number): Promise<string> {
  const workspace = workspaceFor(target);
  if (target.kind !== 'ssh') return (await transport.run(workspace, script, { tag, maxBytes, timeoutMs })).stdout.toString('utf8');
  const command = `lectern_usage() {\n${script}\n}\nif command -v gzip >/dev/null 2>&1; then printf G; lectern_usage | gzip -1 -c; else printf P; lectern_usage; fi`;
  const output = (await transport.run(workspace, command, { tag, maxBytes, timeoutMs })).stdout;
  const flag = String.fromCharCode(output[0] ?? 0);
  if (flag !== 'G' && flag !== 'P') throw new Error('Invalid usage scan response');
  return (flag === 'G' ? await unpack(output.subarray(1), { maxOutputLength: maxBytes }) : output.subarray(1)).toString('utf8');
}

export function usageListScript(cli: UsageCli = 'claude'): string {
  const source = SOURCES[cli];
  return `root=${source.root}
printf 'C\\t%s\\n' "$root"
if [ -L "$root" ] || [ ! -d "$root" ]; then exit 0; fi
cd "$root" || exit 0
if stat -c %s . >/dev/null 2>&1; then
 find ${source.find} -exec stat -c 'F %i %s %n' {} + 2>/dev/null
else
 find ${source.find} -exec stat -f 'F %i %z %N' {} + 2>/dev/null
fi
${cli === 'agy' ? `printf 'M\n'
${agySqliteScript(`${AGY_DIR}/conversation_summaries.db`, q(AGY_META_QUERY))}
` : ''}exit 0`;
}
const AGY_META_QUERY = 'select conversation_id, workspace_uris, parent_conversation_id from conversation_summaries limit 100000';
const UUID_ONLY = new RegExp(`^${UUID}$`);

/** The summaries' rows by transcript path: the first workspace folder, the parent conversation. */
function agyMeta(text: string): Record<string, UsageFileMeta> {
  let rows: unknown;
  try { rows = JSON.parse(text.trim() || '[]'); } catch { return {}; }
  if (!Array.isArray(rows)) return {};
  const meta: Record<string, UsageFileMeta> = {};
  for (const row of rows) {
    const item = row && typeof row === 'object' ? row as Record<string, unknown> : {};
    const id = typeof item.conversation_id === 'string' ? item.conversation_id.toLowerCase() : '';
    if (!UUID_ONLY.test(id)) continue;
    let uris: unknown = [];
    try { uris = JSON.parse(String(item.workspace_uris ?? '[]')); } catch { /* no folders */ }
    const uri = Array.isArray(uris) ? uris.find(value => typeof value === 'string' && value.startsWith('file:///')) : undefined;
    let cwd: string | undefined;
    try { cwd = uri ? decodeURIComponent(uri.slice(7)).replace(/\/+$/, '') || '/' : undefined; } catch { /* not a path */ }
    const parent = typeof item.parent_conversation_id === 'string' && UUID_ONLY.test(item.parent_conversation_id) ? item.parent_conversation_id.toLowerCase() : undefined;
    if (cwd && /[\x00-\x1f]/.test(cwd)) cwd = undefined;
    if (cwd || parent) meta[`./${id}/.system_generated/logs/transcript.jsonl`] = { ...(cwd && { cwd }), ...(parent && { parent }) };
  }
  return meta;
}

export function parseUsageListing(text: string, cli: UsageCli = 'claude'): UsageListing {
  const marker = text.indexOf('\nM\n');
  const meta = marker >= 0 ? agyMeta(text.slice(marker + 3)) : undefined;
  const lines = (marker >= 0 ? text.slice(0, marker) : text).split('\n');
  const first = lines.shift() ?? '';
  if (!first.startsWith('C\t')) throw new Error('Invalid usage list response');
  const config = first.slice(2);
  if (!config.startsWith('/') || /[\x00-\x1f]/.test(config)) throw new Error('The CLI\'s folder must resolve to an absolute POSIX path');
  const files = new Map<string, UsageFileStat>();
  for (const line of lines) {
    const match = /^F (\d+) (\d+) (.+)$/.exec(line);
    if (!match || !SOURCES[cli].path.test(match[3])) continue;
    files.set(match[3], { path: match[3], inode: match[1], size: Number(match[2]) });
  }
  return { config, files: [...files.values()], ...(meta && { meta }) };
}

export async function listUsageFiles(transport: Transport, target: HistoryTarget, cli: UsageCli = 'claude'): Promise<UsageListing> {
  return parseUsageListing(await runPacked(transport, target, usageListScript(cli), `usage.list.${cli}`, 16 * 1024 * 1024, target.kind === 'ssh' ? 60_000 : 30_000), cli);
}

export function usageReadScript(plans: readonly UsageReadPlan[], cli: UsageCli = 'claude'): string {
  const source = SOURCES[cli];
  const files = plans.map(plan => {
    if (!source.path.test(plan.path)) throw new Error(`Not a transcript path: ${plan.path}`);
    const state = plan.state && STATE.test(plan.state) ? plan.state : '';
    const vars = `-v FILE=${q(source.fileId(plan.path))} -v STATE=${q(state)} -v BASE=${plan.offset}`;
    const read = compressed(plan.path)
      ? `if command -v zstd >/dev/null 2>&1; then printf 'S\\t%s\\n' "$f"; zstd -dcq -- "$f" | LC_ALL=C awk -v WANT=-1 ${vars} "$prog"; else printf 'Z\\t%s\\n' "$f"; fi`
      : `printf 'S\\t%s\\n' "$f"; tail -c +${plan.offset + 1} "$f" | head -c ${Math.max(0, plan.size - plan.offset)} | LC_ALL=C awk -v WANT=${Math.max(0, plan.size - plan.offset)} ${vars} "$prog"`;
    return `f=${q(plan.path)}
if [ -f "$f" ] && [ ! -L "$f" ]; then ${read}; else printf 'X\\t%s\\n' "$f"; fi`;
  });
  return `root=${source.root}
cd "$root" || exit 3
prog=${q(source.awk)}
${files.join('\n')}
exit 0`;
}

export function parseUsageReads(text: string, plans: readonly UsageReadPlan[]): UsageFileRead[] {
  const offsets = new Map(plans.map(plan => [plan.path, plan.offset]));
  const reads: UsageFileRead[] = [];
  let current: UsageFileRead | undefined;
  const empty = (path: string) => ({ path, consumed: 0, cwd: '', state: '', requests: [] });
  for (const line of text.split('\n')) {
    if (!line) continue;
    const fields = line.split('\t');
    if (fields[0] === 'X' && offsets.has(fields[1])) { reads.push({ ...empty(fields[1]), missing: true }); current = undefined; continue; }
    if (fields[0] === 'Z' && offsets.has(fields[1])) { reads.push({ ...empty(fields[1]), unreadable: true }); current = undefined; continue; }
    if (fields[0] === 'S' && offsets.has(fields[1])) { current = { ...empty(fields[1]), consumed: offsets.get(fields[1])! }; continue; }
    if (!current) continue;
    if (fields[0] === 'R' && fields.length === 10 && fields.every(field => SAFE.test(field))) {
      const [, id, at, model, ...counts] = fields;
      const [input, cacheWrite, write1h, cacheRead, output, reasoning] = counts.map(Number);
      if (!id || ![input, cacheWrite, write1h, cacheRead, output, reasoning].every(Number.isSafeInteger) || !Number.isFinite(Date.parse(at))) continue;
      const hour = Math.min(write1h, cacheWrite);
      current.requests.push({ id, at: new Date(at).toISOString(), model, input, cacheWrite5m: cacheWrite - hour, cacheWrite1h: hour, cacheRead, output, reasoning: Math.min(reasoning, output) });
    } else if (fields[0] === 'E' && fields.length >= 3 && /^\d+$/.test(fields[1])) {
      current.consumed += Number(fields[1]);
      current.cwd = fields[2].startsWith('/') ? fields[2] : '';
      current.state = fields[3] && STATE.test(fields[3]) ? fields[3] : '';
      reads.push(current);
      current = undefined;
    }
  }
  return reads;
}

/** Plans in batches the target can take in one command: a bounded script and a bounded amount to read. */
export function usageBatches(plans: readonly UsageReadPlan[], maxScript = 24 * 1024, maxBytes = 512 * 1024 * 1024): UsageReadPlan[][] {
  const batches: UsageReadPlan[][] = [];
  let batch: UsageReadPlan[] = [], script = 0, bytes = 0;
  for (const plan of plans) {
    const cost = plan.path.length * 4 + (plan.state?.length ?? 0) + 300, read = compressed(plan.path) ? plan.size * 8 : plan.size - plan.offset;
    if (batch.length && (script + cost > maxScript || bytes + read > maxBytes)) { batches.push(batch); batch = []; script = 0; bytes = 0; }
    batch.push(plan); script += cost; bytes += read;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

export async function readUsageFiles(transport: Transport, target: HistoryTarget, plans: readonly UsageReadPlan[], cli: UsageCli = 'claude'): Promise<UsageFileRead[]> {
  const output = await runPacked(transport, target, usageReadScript(plans, cli), `usage.read.${cli}`, 128 * 1024 * 1024, target.kind === 'ssh' ? 180_000 : 120_000);
  return parseUsageReads(output, plans);
}
