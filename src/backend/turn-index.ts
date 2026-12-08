import { isTranscriptTurnStart, recordRow } from '../core/transcript-store';
import type { JsonRecord } from '../core/jsonl';
import type { TurnIndexEntry } from '../shared/types';
import { turnOpening as opening } from '../shared/turn-opening';

/**
 * The turns of a conversation before its loaded messages, read on the target in one pass of POSIX awk
 * (run with LC_ALL=C over the bytes before the history cursor), so a transcript of hundreds of MB costs
 * a fraction of a second there and a few KB on the wire instead of the whole file. Most of such a file is
 * screenshots and API request blobs; the prompts are a tiny part of it.
 *
 * Every record's uuid and parent (a compaction boundary's logical parent, as TranscriptStore does) is
 * kept; at the end the selected branch is walked back from TIP (the parent the oldest loaded record
 * names but which is not loaded) and the prompt records on it are printed, oldest first:
 *   T <offset> <uuid> <timestamp> <whole: 1|0>   then the record's first HEAD bytes on a line of its own,
 *   P <the first SNIP bytes of its first text block>   for a record longer than HEAD (an image may come first),
 *   R <the first SNIP bytes of the first reply text after that prompt, still JSON-escaped>   (if any),
 *   M <uuid>   when the walk left these bytes (the rest is in an earlier, resumed segment).
 * A prompt candidate is a user record without tool results that is not meta, a compaction summary or shown
 * only in the transcript (those flags come after the long text, past a cut head), nor delivered from elsewhere,
 * or a queued command the user typed (humanTurn); isTranscriptTurnStart
 * decides on its whole record here (heads cut short are judged by their text, see parseTurnIndex).
 * The top-level uuid is the first "uuid" key (records never nest one, 2.1.325–2.1.337); a wrong one only
 * ends the walk early, never jumps elsewhere: parseTurnIndex checks it against the parsed record.
 */
export const TURN_INDEX_AWK = `
function key(s, name,   i, v) {
  i = index(s, "\\"" name "\\":\\""); if (!i) return ""
  v = substr(s, i + length(name) + 4, 40); i = index(v, "\\""); return i ? substr(v, 1, i - 1) : ""
}
# Delivered from elsewhere (another session, a coordinator, an observer, a finished task): not a prompt.
function relayed(s) {
  return index(s, "\\"kind\\":\\"peer\\"") || index(s, "\\"kind\\":\\"coordinator\\"") || index(s, "\\"kind\\":\\"observer\\"") \\
    || index(s, "\\"kind\\":\\"task-notification\\"") || index(s, "\\"commandMode\\":\\"task-notification\\"")
}
{
  len = length($0) + 1; u = key($0, "uuid")
  if (u != "" && !index($0, "\\"isSidechain\\":true")) {
    p = substr($0, 1, 19) == "{\\"parentUuid\\":null," ? "" : key($0, "parentUuid")
    if (index($0, "\\"subtype\\":\\"compact_boundary\\"")) { lp = key($0, "logicalParentUuid"); if (lp != "") p = lp }
    parent[u] = p
    if ((index($0, "\\"type\\":\\"user\\"") && !index($0, "\\"tool_result\\"") && !index($0, "\\"isMeta\\":true") \\
          && !index($0, "\\"isCompactSummary\\":true") && !index($0, "\\"isVisibleInTranscriptOnly\\":true") && !relayed($0)) \\
        || (index($0, "\\"type\\":\\"attachment\\"") && index($0, "\\"type\\":\\"queued_command\\"") && index($0, "\\"humanTurn\\":true") && !relayed($0))) {
      turn[u] = 1; at[u] = offset; stamp[u] = key($0, "timestamp"); head[u] = substr($0, 1, HEAD); whole[u] = (len - 1 <= HEAD)
      if (!whole[u] && (i = index($0, "\\"type\\":\\"text\\",\\"text\\":\\""))) said[u] = substr($0, i + 22, SNIP)
    } else if (index($0, "\\"type\\":\\"assistant\\"") && (i = index($0, "\\"type\\":\\"text\\",\\"text\\":\\""))) {
      text[u] = substr($0, i + 22, SNIP)
    }
  }
  offset += len
}
END {
  n = 0; cur = TIP; steps = 0; reply = ""
  while (cur != "" && (cur in parent) && steps++ <= NR) {
    if (cur in text) reply = cur
    if (cur in turn) { n++; found[n] = cur; first[n] = reply; reply = "" }
    cur = parent[cur]
  }
  for (k = n; k >= 1; k--) {
    u = found[k]
    printf "T\\t%.0f\\t%s\\t%s\\t%d\\n%s\\n", at[u], u, stamp[u], whole[u], head[u]
    if (u in said) printf "P\\t%s\\n", said[u]
    if (first[k] != "") printf "R\\t%s\\n", text[first[k]]
  }
  if (cur != "" && !(cur in parent)) printf "M\\t%s\\n", cur
}`;

export const TURN_HEAD_BYTES = 4096;
export const TURN_SNIPPET_BYTES = 600;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isRecordUuid = (value: string) => UUID.test(value);
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', '"': '"', '\\': '\\', '/': '/' };

/** The text of a JSON string from just after its opening quote, as far as `raw` reaches: up to the closing
 * quote, or where the bytes were cut (mid-escape, mid UTF-8 sequence: dropped). */
export function decodeJsonPrefix(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '"') break;
    if (c !== '\\') { out += c; continue; }
    const e = raw[++i];
    if (e === undefined) break;
    if (e === 'u') {
      const hex = raw.slice(i + 1, i + 5);
      if (!/^[0-9a-f]{4}$/i.test(hex)) break;
      out += String.fromCharCode(parseInt(hex, 16)); i += 4; continue;
    }
    out += ESCAPES[e] ?? '';
  }
  return out.replace(/�+$/u, '').replace(/[\uD800-\uDBFF]$/u, '');
}

export { turnOpening as opening } from '../shared/turn-opening';

// Records that never start a turn, recognizable from the opening of a record cut short.
const NOT_A_PROMPT = /^\s*(?:<local-command-(?:caveat|stdout|stderr)>|<bash-(?:stdout|stderr)>|<task-notification>|<system-reminder>|\[Request interrupted by user|Caveat: The messages below)/;

function promptOf(head: string, whole: boolean, uuid: string, sessionId: string, said?: string): string | undefined {
  if (whole) {
    let record: JsonRecord;
    try { record = JSON.parse(head) as JsonRecord; } catch { return; }
    if (record.uuid !== uuid || !isTranscriptTurnStart(record, sessionId)) return;
    return opening(recordRow(record).text ?? '');
  }
  // A long paste or an image: judged by its opening only (text content, else its first text block, else a
  // queued command's prompt).
  const field = (name: string) => { const at = head.indexOf(name); return at < 0 ? undefined : decodeJsonPrefix(head.slice(at + name.length)); };
  const text = field('"content":"') ?? (said === undefined ? undefined : decodeJsonPrefix(said)) ?? field('"prompt":"') ?? '';
  return NOT_A_PROMPT.test(text) ? undefined : opening(text);
}

/** The output of TURN_INDEX_AWK: the turns, oldest first (offsets plus `base`), and the uuid the walk
 * left the scanned bytes for (`missing`: continue in the resumed segment before them). */
export function parseTurnIndex(output: string, sessionId: string, base = 0): { entries: TurnIndexEntry[]; missing?: string } {
  const lines = output.split('\n'), entries: TurnIndexEntry[] = [];
  let missing: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('M\t')) { const uuid = line.slice(2); if (isRecordUuid(uuid)) missing = uuid; continue; }
    if (!line.startsWith('T\t')) continue;
    const [, offset, uuid, timestamp, whole] = line.split('\t');
    const head = lines[++i] ?? '';
    const said = lines[i + 1]?.startsWith('P\t') ? lines[++i].slice(2) : undefined;
    const reply = lines[i + 1]?.startsWith('R\t') ? opening(decodeJsonPrefix(lines[++i].slice(2))) : '';
    if (!isRecordUuid(uuid) || !/^\d+$/.test(offset)) continue;
    const prompt = promptOf(head, whole === '1', uuid, sessionId, said);
    if (prompt === undefined) continue;
    entries.push({ uuid, offset: base + Number(offset), ...(timestamp && { timestamp }), prompt, ...(reply && { reply }) });
  }
  return { entries, ...(missing && { missing }) };
}
