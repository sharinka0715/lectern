import { gunzipSync } from 'node:zlib';
import type { UsageRequest } from '../shared/usage';
import { quoteShell as q, type Transport, validateWorkspace } from './transport';
import type { HistoryTarget, Workspace } from '../shared/types';

/**
 * Claude Code's token usage, read on the target machine without bringing its conversations over.
 *
 * Every model request Claude Code makes is an assistant record with `message.usage` (input, cache read, cache
 * writes split into 5-minute and 1-hour buckets, output, and since 2.1.34x `output_tokens_details.thinking_tokens`).
 * A reply with several content blocks is written as several records with the same `message.id` and the same usage
 * (tests/fixtures: background-count-*, subagent-shells-*), and a resumed copy repeats the earlier records in another
 * file, so requests are told apart by that id across all the machine's files (the service does that).
 *
 * Two commands: the list (each transcript's inode and size under the projects folder: main conversations and their
 * subagents), then, for the files that grew or are new, POSIX awk over the new bytes only (LC_ALL=C, from the byte
 * where the last read stopped) printing one line per request. The last line of the bytes is taken only if it is
 * complete; otherwise the next read starts at it.
 *
 * The awk does not parse JSON: record keys are found by their quoted names. Text in a record is JSON-escaped, so a
 * quoted key can only be a key; tool inputs (before `usage` in the message) can have any key, which is why the usage
 * is the record's last `"usage":{`, the time and folder its last `"timestamp"`/`"cwd"` (top-level keys come after the
 * message), and the id and model the first ones in the message (they come before its content).
 */
export const USAGE_AWK = `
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
{
  start = sum; sum += length($0) + 1
  if (pending != "") { printf "%s", pending; pending = "" }
  if (!index($0, "\\"type\\":\\"assistant\\"") || !(u = lastAt($0, "\\"usage\\":{")) || !(m = index($0, "\\"message\\":{"))) next
  msg = substr($0, m, 400); id = str(msg, "id"); if (id == "") id = str($0, "requestId")
  if (id == "" || (id in seen)) next
  usage = substr($0, u, 2000)
  i = num(usage, "input_tokens"); cw = num(usage, "cache_creation_input_tokens"); cr = num(usage, "cache_read_input_tokens")
  o = num(usage, "output_tokens"); if (i + cw + cr + o == 0) next
  t = lastAt($0, "\\"timestamp\\":\\""); ts = t ? str(substr($0, t, 80), "timestamp") : ""
  c = lastAt($0, "\\"cwd\\":\\""); if (c) cwd = str(substr($0, c, 4200), "cwd")
  seen[id] = 1
  pending = sprintf("R\\t%s\\t%s\\t%s\\t%.0f\\t%.0f\\t%.0f\\t%.0f\\t%.0f\\t%.0f\\n", id, ts, str(msg, "model"), i, cw, num(usage, "ephemeral_1h_input_tokens"), cr, o, num(usage, "thinking_tokens"))
}
END {
  # The bytes end with a newline exactly when the lines account for all of them.
  if (sum == WANT && pending != "") printf "%s", pending
  printf "E\\t%.0f\\t%s\\n", (sum == WANT ? sum : start), cwd
}`;

/** A transcript as the list gives it, by its path under the projects folder (`./<project>/<id>.jsonl`). */
export interface UsageFileStat { path: string; inode: string; size: number }
export interface UsageListing { config: string; files: UsageFileStat[] }
/** What a read of a file's new bytes found: its requests, how far it got (the next read starts there), its folder. */
export interface UsageFileRead { path: string; missing?: boolean; consumed: number; cwd: string; requests: UsageRequest[] }

const FILE_PATH = /^\.\/[A-Za-z0-9._-]+\/(?:[0-9a-fA-F-]{36}\.jsonl|[0-9a-fA-F-]{36}\/subagents\/agent-[A-Za-z0-9_-]+\.jsonl)$/;
const SAFE = /^[^\t\n]*$/;

/** The conversation a transcript belongs to: its own id, or for a subagent's the conversation that started it. */
export function usageSession(file: string): string {
  const parts = file.split('/');
  return parts.length === 3 ? parts[2].replace(/\.jsonl$/, '') : parts[2];
}

function workspaceFor(target: HistoryTarget): Workspace {
  return validateWorkspace({ id: 'usage-scan', name: 'Usage scan', cwd: '~', kind: target.kind, host: target.host, port: target.port });
}
/** Over SSH the output is gzipped where the target has gzip (as the history scan does). */
async function runPacked(transport: Transport, target: HistoryTarget, script: string, tag: string, maxBytes: number, timeoutMs: number): Promise<string> {
  const workspace = workspaceFor(target);
  if (target.kind !== 'ssh') return (await transport.run(workspace, script, { tag, maxBytes, timeoutMs })).stdout.toString('utf8');
  const command = `lectern_usage() {\n${script}\n}\nif command -v gzip >/dev/null 2>&1; then printf G; lectern_usage | gzip -1 -c; else printf P; lectern_usage; fi`;
  const output = (await transport.run(workspace, command, { tag, maxBytes, timeoutMs })).stdout;
  const flag = String.fromCharCode(output[0] ?? 0);
  if (flag !== 'G' && flag !== 'P') throw new Error('Invalid usage scan response');
  return (flag === 'G' ? gunzipSync(output.subarray(1), { maxOutputLength: maxBytes }) : output.subarray(1)).toString('utf8');
}

const CONFIG = '"${CLAUDE_CONFIG_DIR:-$HOME/.claude}"';

export function usageListScript(): string {
  return `config=${CONFIG}
printf 'C\\t%s\\n' "$config"
if [ -L "$config/projects" ] || [ ! -d "$config/projects" ]; then exit 0; fi
cd "$config/projects" || exit 0
if stat -c %s . >/dev/null 2>&1; then
 find . -maxdepth 4 -type f -name '*.jsonl' -exec stat -c 'F %i %s %n' {} + 2>/dev/null
else
 find . -maxdepth 4 -type f -name '*.jsonl' -exec stat -f 'F %i %z %N' {} + 2>/dev/null
fi
exit 0`;
}

export function parseUsageListing(text: string): UsageListing {
  const lines = text.split('\n');
  const first = lines.shift() ?? '';
  if (!first.startsWith('C\t')) throw new Error('Invalid usage list response');
  const config = first.slice(2);
  if (!config.startsWith('/') || /[\x00-\x1f]/.test(config)) throw new Error('Claude configuration directory must resolve to an absolute POSIX path');
  const files = new Map<string, UsageFileStat>();
  for (const line of lines) {
    const match = /^F (\d+) (\d+) (.+)$/.exec(line);
    if (!match || !FILE_PATH.test(match[3])) continue;
    files.set(match[3], { path: match[3], inode: match[1], size: Number(match[2]) });
  }
  return { config, files: [...files.values()] };
}

export async function listUsageFiles(transport: Transport, target: HistoryTarget): Promise<UsageListing> {
  return parseUsageListing(await runPacked(transport, target, usageListScript(), 'usage.list', 16 * 1024 * 1024, target.kind === 'ssh' ? 60_000 : 30_000));
}

export interface UsageReadPlan { path: string; offset: number; size: number }

export function usageReadScript(plans: readonly UsageReadPlan[]): string {
  const files = plans.map(plan => {
    if (!FILE_PATH.test(plan.path)) throw new Error(`Not a transcript path: ${plan.path}`);
    const want = Math.max(0, plan.size - plan.offset);
    return `f=${q(plan.path)}
if [ -f "$f" ] && [ ! -L "$f" ]; then printf 'S\\t%s\\n' "$f"; tail -c +${plan.offset + 1} "$f" | head -c ${want} | LC_ALL=C awk -v WANT=${want} "$prog"; else printf 'X\\t%s\\n' "$f"; fi`;
  });
  return `config=${CONFIG}
cd "$config/projects" || exit 3
prog=${q(USAGE_AWK)}
${files.join('\n')}
exit 0`;
}

export function parseUsageReads(text: string, plans: readonly UsageReadPlan[]): UsageFileRead[] {
  const offsets = new Map(plans.map(plan => [plan.path, plan.offset]));
  const reads: UsageFileRead[] = [];
  let current: UsageFileRead | undefined;
  for (const line of text.split('\n')) {
    if (!line) continue;
    const fields = line.split('\t');
    if (fields[0] === 'X' && offsets.has(fields[1])) { reads.push({ path: fields[1], missing: true, consumed: 0, cwd: '', requests: [] }); current = undefined; continue; }
    if (fields[0] === 'S' && offsets.has(fields[1])) { current = { path: fields[1], consumed: offsets.get(fields[1])!, cwd: '', requests: [] }; continue; }
    if (!current) continue;
    if (fields[0] === 'R' && fields.length === 10 && fields.every(field => SAFE.test(field))) {
      const [, id, at, model, ...counts] = fields;
      const [input, cacheWrite, write1h, cacheRead, output, reasoning] = counts.map(Number);
      if (!id || ![input, cacheWrite, write1h, cacheRead, output, reasoning].every(Number.isSafeInteger) || !Number.isFinite(Date.parse(at))) continue;
      const hour = Math.min(write1h, cacheWrite);
      current.requests.push({ id, at: new Date(at).toISOString(), model, input, cacheWrite5m: cacheWrite - hour, cacheWrite1h: hour, cacheRead, output, reasoning: Math.min(reasoning, output) });
    } else if (fields[0] === 'E' && fields.length === 3 && /^\d+$/.test(fields[1])) {
      current.consumed += Number(fields[1]);
      current.cwd = fields[2].startsWith('/') ? fields[2] : '';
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
    const cost = plan.path.length * 3 + 200, read = plan.size - plan.offset;
    if (batch.length && (script + cost > maxScript || bytes + read > maxBytes)) { batches.push(batch); batch = []; script = 0; bytes = 0; }
    batch.push(plan); script += cost; bytes += read;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

export async function readUsageFiles(transport: Transport, target: HistoryTarget, plans: readonly UsageReadPlan[]): Promise<UsageFileRead[]> {
  const script = usageReadScript(plans);
  const output = await runPacked(transport, target, script, 'usage.read', 128 * 1024 * 1024, target.kind === 'ssh' ? 180_000 : 120_000);
  return parseUsageReads(output, plans);
}
