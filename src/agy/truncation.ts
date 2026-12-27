import { t } from '../shared/i18n';
import { agyFullTranscriptPath, agySqliteScript } from './discovery';
import { agyDatabasePath, protobufFields, stepTime } from './step-times';
import type { TranscriptLine } from './transcript';

/**
 * agy 1.5.27 keeps long strings short in transcript.jsonl and names the fields it cut in the line's `truncated_fields`:
 * a reply's text or thinking, a tool's result, a system message or a compaction summary over about 4 KB keeps its first
 * and last 2 KB with "\n<truncated N bytes>\n" between them (N: the UTF-8 bytes left out), and a tool call's argument
 * (its JSON text) keeps its start with "\n<truncated N bytes>" after it. Its database (conversations/<id>.db, table
 * steps, one row per step index of the current branch) keeps the step whole in `step_payload` (protobuf).
 *
 * The bytes a cut left out come back by a query in the database (sqlite3 or Python, as the end times): the bytes after the
 * last part (ANCHOR bytes) of what was kept before the cut, checked against the start of what was kept after it, so only
 * what is missing travels. A tool call's arguments: the reply's whole row, whose field 20 is the reply (1: its text,
 * 3: thinking, 7: each tool call { 2: name, 3: arguments as JSON }). A row counts only when its step was created when
 * the line says (a rewind gives the index to another step). What cannot come back says that it was left out.
 */
const MARKER = /\n<truncated (\d+) bytes>(\n|$)/g;
/** How much of what was kept before a cut finds it in the row (a 64-byte one matched a repeated stretch of a log), and
 * the shorter one tried when that is not in the row. */
const ANCHOR = 256, SHORT_ANCHOR = 64;
/** How much of what was kept after a cut checks the bytes found. */
const CHECK = 64;
/** At most this many bytes come back per read (replies first, then tool results from the newest), in queries of up to PER_QUERY cuts. */
export const RESTORE_BYTES = 8 * 1024 * 1024;
const PER_QUERY = 40;
// Each query is in the script twice (sqlite3, else Python): about 50 KiB of script.
const SCRIPT_BYTES = 24 * 1024;
/** A reply whose row is larger is not read whole for its tool calls. */
const ROW_BYTES = 4 * 1024 * 1024;

type Path = (string | number)[];
interface Line { index: number; step: Record<string, unknown> & { step_index: number; type?: string; created_at?: string } }
/** A cut with what was kept on both sides (`span`), or a tool call argument's (`call`: restored from the whole row). */
type Cut = { line: number; step: number; path: Path; at: number; bytes: number; kind: 'span'; head: Buffer; tail: Buffer }
  | { line: number; step: number; path: Path; at: number; bytes: number; kind: 'call' };
export interface Truncations { lines: Line[]; cuts: Cut[] }

/** Every string under `value` with its path. */
function* strings(value: unknown, path: Path): Generator<[Path, string]> {
  if (typeof value === 'string') yield [path, value];
  else if (Array.isArray(value)) for (const [index, item] of value.entries()) yield* strings(item, [...path, index]);
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) yield* strings(item, [...path, key]);
}
function at(root: unknown, path: Path): unknown {
  return path.reduce<unknown>((value, key) => value && typeof value === 'object' ? (value as Record<string | number, unknown>)[key] : undefined, root);
}
function put(root: unknown, path: Path, value: unknown) {
  const parent = at(root, path.slice(0, -1));
  if (parent && typeof parent === 'object') (parent as Record<string | number, unknown>)[path.at(-1)!] = value;
}

/** The cuts in the lines read: of each line agy marked (`truncated_fields`), every marker in the fields it names. */
export function findTruncations(lines: readonly TranscriptLine[]): Truncations {
  const found: Truncations = { lines: [], cuts: [] };
  lines.forEach((line, index) => {
    if (!line.text.includes('"truncated_fields"')) return;
    let step: Line['step'];
    try { step = JSON.parse(line.text); } catch { return; }
    if (!step || typeof step !== 'object' || !Number.isSafeInteger(step.step_index) || !Array.isArray(step.truncated_fields)) return;
    found.lines.push({ index, step });
    for (const field of step.truncated_fields) {
      if (typeof field !== 'string' || !(field in step)) continue;
      for (const [path, text] of strings(step[field], [field])) {
        for (const match of text.matchAll(MARKER)) {
          const bytes = Number(match[1]), head = Buffer.from(text.slice(0, match.index)), tail = Buffer.from(text.slice(match.index! + match[0].length));
          if (!Number.isSafeInteger(bytes) || bytes <= 0) continue;
          if (match[2] && head.length >= 16 && tail.length) found.cuts.push({ line: index, step: step.step_index, path, at: match.index!, bytes, kind: 'span', head, tail });
          else if (!match[2] && path[0] === 'tool_calls') found.cuts.push({ line: index, step: step.step_index, path, at: match.index!, bytes, kind: 'call' });
        }
      }
    }
  });
  return found;
}

/** The cuts to restore in one read: replies, thinking, messages and summaries first, then tool results from the newest,
 * up to RESTORE_BYTES left out. */
export function restorable(found: Truncations): Cut[] {
  const type = (cut: Cut) => found.lines.find(line => line.index === cut.line)?.step.type;
  const ordered = [...found.cuts].sort((a, b) => Number(type(a) === 'GENERIC') - Number(type(b) === 'GENERIC') || b.line - a.line);
  let total = 0;
  return ordered.filter(cut => (total += cut.bytes) <= RESTORE_BYTES);
}
const hex = (bytes: Buffer) => bytes.toString('hex');
/** The commands that read the cuts back (each cut's index in `cuts` as `k`): the bytes after the anchor and the check, or
 * a reply's whole row for its tool calls (once per step). A local command's script is one argument of sh -c (Linux takes
 * 128 KiB at most): each command holds up to SCRIPT_BYTES of queries, each query's rows after "@rows". */
export function restoreScripts(conversation: string, cuts: readonly Cut[]): string[] {
  const selects: string[] = [], rows = new Set<number>();
  cuts.forEach((cut, k) => {
    if (cut.kind === 'call') {
      if (rows.has(cut.step)) return;
      rows.add(cut.step);
      selects.push(`select ${k} as k, hex(metadata) as m, 1 as p, hex(step_payload) as x from steps where idx = ${cut.step} and length(step_payload) <= ${ROW_BYTES}`);
      return;
    }
    // `p`: where the left-out bytes start in the row, after the long anchor, else the short one (a compaction summary's
    // text runs over a field boundary within 256 bytes of its cut), else 0.
    const long = Math.min(ANCHOR, cut.head.length), short = Math.min(SHORT_ANCHOR, cut.head.length), check = Math.min(CHECK, cut.tail.length);
    selects.push(`select ${k} as k, m, p, hex(substr(b, p, ${cut.bytes + check})) as x from (select m, b, case when a > 0 then a + ${long} when c > 0 then c + ${short} else 0 end as p `
      + `from (select hex(metadata) as m, step_payload as b, instr(step_payload, x'${hex(cut.head.subarray(-long))}') as a, `
      + `instr(step_payload, x'${hex(cut.head.subarray(-short))}') as c from steps where idx = ${cut.step}))`);
  });
  const scripts: string[] = [];
  let query: string[] = [], script: string[] = [], size = 0;
  const endQuery = () => { if (query.length) script.push(`printf '\\n@rows\\n'\n${agySqliteScript(agyDatabasePath(conversation), quote(query.join(' union all ')))}`); query = []; };
  for (const select of selects) {
    if (size + select.length > SCRIPT_BYTES && (query.length || script.length)) { endQuery(); scripts.push(script.join('\n')); script = []; size = 0; }
    if (query.length >= PER_QUERY) endQuery();
    query.push(select); size += select.length + 16;
  }
  endQuery();
  if (script.length) scripts.push(script.join('\n'));
  return scripts;
}
const quote = (text: string) => `'${text.replace(/'/g, `'"'"'`)}'`;
/** The most bytes a restoreScripts command's output can take (`cuts`: all of them). */
export function restoreOutputBytes(cuts: readonly Cut[]): number {
  const steps = new Set(cuts.filter(cut => cut.kind === 'call').map(cut => cut.step));
  return cuts.reduce((sum, cut) => sum + (cut.kind === 'span' ? 2 * (cut.bytes + CHECK) + 256 : 0), 0) + steps.size * (2 * ROW_BYTES + 256) + 64 * 1024;
}

interface Row { k: number; m?: string; p?: number; x?: string }
/** restoreScript's output: the rows of each query (undefined: the database could not be read). */
export function parseRestoreRows(output: string): Row[] | undefined {
  const rows: Row[] = [];
  for (const part of output.split('\n@rows\n').slice(1)) {
    const text = part.trim();
    if (text === 'none') return undefined;
    let parsed: unknown;
    try { parsed = JSON.parse(text || '[]'); } catch { continue; }
    if (Array.isArray(parsed)) for (const row of parsed) if (row && typeof row === 'object' && Number.isSafeInteger((row as Row).k)) rows.push(row as Row);
  }
  return rows;
}

/** The step a row is, by when it was created (a rewind gives an index to another step; as stepEnd). */
function sameStep(row: Row, step: Line['step']): boolean {
  const created = typeof row.m === 'string' ? stepTime(row.m)?.created : undefined, line = Date.parse(step.created_at ?? '');
  return created !== undefined && Number.isFinite(line) && Math.abs(Math.floor(created / 1000) * 1000 - line) <= 1000;
}
/** What a span cut left out, from its row: the bytes found right after the anchor (`p`: where they start), before the check. */
function spanBytes(cut: Extract<Cut, { kind: 'span' }>, row: Row): Buffer | undefined {
  if (!row.p || typeof row.x !== 'string' || !/^(?:[0-9a-f]{2})*$/i.test(row.x)) return;
  const found = Buffer.from(row.x, 'hex'), check = cut.tail.subarray(0, CHECK);
  if (found.length !== cut.bytes + check.length || !found.subarray(cut.bytes).equals(check)) return;
  return found.subarray(0, cut.bytes);
}
/** A reply row's tool calls (field 20, each in field 7: 2 its name, 3 its arguments as JSON). */
function rowCalls(row: Row): { name: string; args: Record<string, unknown> }[] | undefined {
  if (typeof row.x !== 'string' || !/^(?:[0-9a-f]{2})*$/i.test(row.x)) return;
  try {
    const reply = protobufFields(Buffer.from(row.x, 'hex')).find(([field, value]) => field === 20 && value instanceof Uint8Array)?.[1] as Uint8Array | undefined;
    if (!reply) return;
    return protobufFields(reply).filter(([field, value]) => field === 7 && value instanceof Uint8Array).map(([, value]) => {
      const call = new Map(protobufFields(value as Uint8Array).filter(([, part]) => part instanceof Uint8Array) as [number, Uint8Array][]);
      const args = JSON.parse(Buffer.from(call.get(3) ?? Buffer.from('{}')).toString('utf8'));
      return { name: Buffer.from(call.get(2) ?? Buffer.alloc(0)).toString('utf8'), args: args && typeof args === 'object' && !Array.isArray(args) ? args : {} };
    });
  } catch { return; }
}

/** The lines with what came back put in place and the rest of the markers saying what was left out (`left`), except in
 * a tool call's arguments (JSON text, shown as the call's input). `rows`: parseRestoreRows of restoreScript(`cuts`). */
export function applyRestores(lines: readonly TranscriptLine[], found: Truncations, cuts: readonly Cut[], rows: Row[] | undefined): { lines: TranscriptLine[]; restored: number; left: number; unresolved: number[] } {
  const byK = new Map((rows ?? []).map(row => [row.k, row]));
  const middles = new Map<Cut, string>(), calls = new Map<number, ReturnType<typeof rowCalls>>();
  cuts.forEach((cut, k) => {
    const line = found.lines.find(item => item.index === cut.line), row = byK.get(k);
    if (!line) return;
    if (cut.kind === 'call') { if (!calls.has(cut.step)) calls.set(cut.step, row && sameStep(row, line.step) ? rowCalls(row) : undefined); return; }
    const bytes = row && sameStep(row, line.step) ? spanBytes(cut, row) : undefined, text = bytes?.toString('utf8');
    if (bytes && text !== undefined && Buffer.byteLength(text) === bytes.length) middles.set(cut, text);
  });
  let restored = 0, left = 0;
  const out = [...lines], unresolved: number[] = [];
  for (const { index, step } of found.lines) {
    const leftBefore = left;
    const fields = (step.truncated_fields as unknown[]).filter((field): field is string => typeof field === 'string' && field in step);
    for (const field of fields) for (const [path, text] of [...strings(step[field], [field])]) {
      if (!text.includes('<truncated ')) continue;
      const key = JSON.stringify(path), mine = found.cuts.filter(cut => cut.line === index && JSON.stringify(cut.path) === key);
      if (field === 'tool_calls') {
        const call = mine.find(cut => cut.kind === 'call'), listed = calls.get(step.step_index), own = step.tool_calls as { name?: string }[] | undefined;
        const value = call && listed && own && listed.length === own.length && listed.every((item, i) => item.name === own[i]?.name)
          && path[2] === 'args' && Object.hasOwn(listed[path[1] as number]?.args ?? {}, path[3] as string) ? listed[path[1] as number].args[path[3] as string] : undefined;
        if (value !== undefined) { put(step, path, JSON.stringify(value)); restored++; } else left++;
        continue;
      }
      let rebuilt = '', last = 0;
      for (const match of text.matchAll(MARKER)) {
        const cut = mine.find(item => item.at === match.index), middle = cut && middles.get(cut);
        rebuilt += text.slice(last, match.index) + (middle ?? `\n${t('agy.truncatedHere', { bytes: match[1] })}${match[2]}`);
        if (middle !== undefined) restored++; else left++;
        last = match.index! + match[0].length;
      }
      put(step, path, rebuilt + text.slice(last));
    }
    out[index] = { ...lines[index], text: JSON.stringify(step) };
    if (left > leftBefore) unresolved.push(index);
  }
  return { lines: out, restored, left, unresolved };
}

/** Fallback when SQLite lacked or mismatched a truncated line: pull those exact steps from transcript_full.jsonl. */
export function fullTranscriptRestoreScript(conversation: string, steps: readonly number[]): string {
  const unique = [...new Set(steps.filter(step => Number.isSafeInteger(step) && step >= 0))];
  if (!unique.length) return ':';
  const want = `,${unique.join(',')},`;
  return `f=${agyFullTranscriptPath(conversation)}\n[ -f "$f" ] || exit 0\nLC_ALL=C awk -v want=${quote(want)} 'match($0, /"step_index":[0-9]+/) { s = substr($0, RSTART + 13, RLENGTH - 13); if (index(want, "," s ",") > 0) print }' "$f"`;
}

/** Replaces unresolved truncated lines with matching full lines from transcript_full.jsonl (same step_index and created_at). */
export function applyFullTranscriptRestores(lines: readonly TranscriptLine[], found: Truncations, fullOutput: string, only?: ReadonlySet<number>): { lines: TranscriptLine[]; restored: number } {
  if (!fullOutput.trim()) return { lines: [...lines], restored: 0 };
  const byStep = new Map<number, Record<string, unknown>[]>();
  for (const raw of fullOutput.split('\n')) {
    if (!raw.trim()) continue;
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(raw) as Record<string, unknown>; } catch { continue; }
    if (!parsed || typeof parsed !== 'object' || !Number.isSafeInteger(parsed.step_index)) continue;
    const stepIndex = parsed.step_index as number;
    const list = byStep.get(stepIndex) ?? [];
    list.push(parsed);
    byStep.set(stepIndex, list);
  }
  const out = [...lines];
  let restored = 0;
  for (const { index, step } of found.lines) {
    if (only && !only.has(index)) continue;
    const candidates = byStep.get(step.step_index);
    if (!candidates?.length) continue;
    const match = [...candidates].reverse().find(item => !step.created_at || item.created_at === step.created_at) ?? candidates.at(-1)!;
    out[index] = { ...lines[index], text: JSON.stringify(match) };
    restored++;
  }
  return { lines: out, restored };
}
