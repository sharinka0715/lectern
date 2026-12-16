import type { JsonRecord } from '../core/jsonl';
import { isTranscriptTurnStart, recordRow } from '../core/transcript-store';
import { decodeJsonPrefix, TURN_HEAD_BYTES, TURN_SNIPPET_BYTES } from '../backend/turn-index';
import { quoteShell as q } from '../backend/transport';
import { turnOpening as opening } from '../shared/turn-opening';
import type { TurnIndexEntry, TurnScan } from '../shared/types';
import { boundaryId, lineId, translateStep, type AgyStep, type TranslateContext } from './transcript';

/**
 * The turn rail's older turns of an Antigravity CLI conversation (backend/turn-index.ts does it for Claude Code):
 * one pass of POSIX awk over the transcript's bytes before the history cursor (LC_ALL=C), on the target.
 *
 * Every line gets its parent as AgyTopology places it (the latest earlier line whose step index is one less: a
 * rewind appends the new branch with the step indices again), keyed by byte offset. At the end the selected branch
 * is walked back from TIP (the offset of the line the oldest loaded record names as its parent, lineOffset) to the
 * nearest CHECKPOINT (a compaction: /compact or automatic; the rail goes no further) and the typed prompts on it
 * (USER_INPUT from USER_EXPLICIT) are printed, oldest first:
 *   T <offset> <created_at> <whole: 1|0> <answered: 1|0>   then its first HEAD bytes on a line of its own,
 *   P <the first SNIP bytes of its content>   for a line longer than HEAD,
 *   R <the first SNIP bytes of the first reply text it shows with its work folded (MessageDisplay: the steps that call
 *      tools before an answer, unless all they call is update_steps), still JSON-escaped>   (if any),
 *   C <offset> <created_at>   when it stopped at a CHECKPOINT: there is more before it.
 * `answered`: a model step (a reply or an API error) follows the prompt on the branch before the next prompt; a
 * command the model did not answer (/compact, before its CHECKPOINT) is no turn of the conversation, so none here.
 * Top-level keys come before the content, tool_calls last (escaped JSON inside strings never matches a key).
 */
export const AGY_TURN_INDEX_AWK = `
function field(s, name,   v) {
  if (!match(s, "\\"" name "\\":\\"[^\\"]*\\"")) return ""
  return substr(s, RSTART + length(name) + 4, RLENGTH - length(name) - 5)
}
# Whether a JSON string's opening says something (not empty, not only spaces and escaped line ends).
function says(s,   v) { v = s; gsub(/\\\\[nrt]/, "", v); gsub(/^ +/, "", v); return v != "" && substr(v, 1, 1) != "\\"" }
{
  len = length($0) + 1
  if (match($0, /"step_index":[0-9]+/)) {
    s = substr($0, RSTART + 13, RLENGTH - 13) + 0; k = sprintf("%.0f", o)
    step[k] = s
    t = match($0, /"type":"[A-Z_]+"/) ? substr($0, RSTART + 8, RLENGTH - 9) : ""
    # The line with the index one less, or less still where agy left steps out (AgyTopology).
    p = ""
    for (j = s - 1; j >= 0 && p == ""; j--) if (j in latest) p = latest[j]
    par[k] = p
    latest[s] = k
    if (t == "USER_INPUT" || t == "PLANNER_RESPONSE" || t == "CHECKPOINT" || t == "ERROR_MESSAGE") {
      c = index($0, "\\"tool_calls\\":["); top = c ? substr($0, 1, c - 1) : $0
      if (t == "USER_INPUT" && field(top, "source") == "USER_EXPLICIT") {
        kind[k] = "P"; stamp[k] = field(top, "created_at"); head[k] = substr($0, 1, HEAD); whole[k] = (len - 1 <= HEAD)
        if (!whole[k] && (i = index(top, "\\"content\\":\\""))) said[k] = substr(top, i + 11, SNIP)
      } else if (t == "CHECKPOINT") { kind[k] = "C"; stamp[k] = field(top, "created_at") }
      else {
        kind[k] = "A"
        if (t == "PLANNER_RESPONSE" && (i = index(top, "\\"content\\":\\""))) { r = substr(top, i + 11, SNIP); if (says(r)) text[k] = r }
        # A step that calls tools (work unless all it calls is update_steps), or the answer that ends them (MessageDisplay).
        if (t == "PLANNER_RESPONSE" && (i = index($0, "\\"tool_calls\\":[{"))) {
          calls[k] = 1; rest = substr($0, i)
          if (gsub(/[{]"name":"/, "&", rest) > gsub(/[{]"name":"update_steps"/, "&", rest)) work[k] = 1
        } else if (t == "PLANNER_RESPONSE" && field(top, "status") == "DONE") answer[k] = 1
      }
    }
  }
  o += len
}
# The first reply text a turn shows with its work folded (MessageDisplay.processesOf), its steps seq[m-1] (first) to
# seq[0]: a stretch of steps with calls hides when an answer ends it after work; any other text shows.
function opening(m,   i, x, open, busy, held) {
  open = 0; busy = 0; held = ""
  for (i = m - 1; i >= 0; i--) {
    x = seq[i]
    if (x in calls) { if (!open) { open = 1; busy = 0; held = "" }; if (x in work) busy = 1 }
    else if (open && (x in answer)) { open = 0; if (!busy && held != "") return held; if (x in text) return x; held = ""; continue }
    else if (!open && (x in text)) return x
    if (open && held == "" && (x in text)) held = x
  }
  return held
}
END {
  n = 0; cur = TIP; steps = 0; m = 0; answered = 0; stop = ""; root = ""
  while (cur != "" && (cur in par) && steps++ <= NR) {
    if (kind[cur] == "C") { stop = cur; break }
    root = cur
    if (kind[cur] == "A") { answered = 1; seq[m++] = cur }
    if (kind[cur] == "P") { n++; found[n] = cur; first[n] = opening(m); said_to[n] = answered; m = 0; answered = 0 }
    cur = par[cur]
  }
  for (j = n; j >= 1; j--) {
    u = found[j]
    printf "T\\t%s\\t%s\\t%d\\t%d\\n%s\\n", u, stamp[u], whole[u], said_to[j], head[u]
    if (u in said) printf "P\\t%s\\n", said[u]
    if (first[j] != "") printf "R\\t%s\\n", text[first[j]]
  }
  if (stop != "") printf "C\\t%s\\t%s\\n", stop, stamp[stop]
  else if (root != "") printf "S\\t%d\\n", step[root]
}`;

/** The scan of `path` (a shell word) before `before`, walked back from the line at offset `tip`; "changed" when the
 * file is no longer the one the cursor read (another inode). */
export function agyTurnIndexScript(path: string, cursor: { before: number; inode: string }, tip: number): string {
  const inode = cursor.inode.replace(/[^0-9]/g, '');
  return `f=${path}
[ "$(ls -di "$f" 2>/dev/null | awk '{print $1}')" = '${inode}' ] || { printf 'changed\\n'; exit 0; }
printf 'ok\\n'
head -c ${Math.max(0, Math.floor(cursor.before))} "$f" | LC_ALL=C awk -v TIP=${q(String(tip))} -v HEAD=${TURN_HEAD_BYTES} -v SNIP=${TURN_SNIPPET_BYTES} ${q(AGY_TURN_INDEX_AWK)}`;
}

const GOAL_MARKER = /\s*<!-- GOAL_(?:COMPLETE|CANCELLED) -->\s*/g;

/** The prompt of a candidate line, and whether it is a command (a turn only once the model answered it): a whole
 * line as the conversation shows it (translateStep), a longer one by the opening of its typed text. */
function promptOf(head: string, whole: boolean, offset: number, context: TranslateContext, said?: string): { prompt: string; command: boolean } | undefined {
  const id = lineId(context.conversation, offset);
  if (whole) {
    let step: AgyStep;
    try { step = JSON.parse(head) as AgyStep; } catch { return; }
    if (!step || typeof step !== 'object' || !Number.isSafeInteger(step.step_index)) return;
    const record = translateStep(step, context, { id, parent: null }).find(item => item.uuid === id) as JsonRecord | undefined;
    if (!record || !isTranscriptTurnStart(record, context.sessionId ?? context.conversation)) return;
    const row = recordRow(record);
    return { prompt: opening(row.text ?? ''), command: row.kind === 'command' };
  }
  const at = head.indexOf('"content":"');
  const raw = said ?? (at < 0 ? undefined : head.slice(at + 11));
  if (raw === undefined) return;
  // agy wraps the typed text: "<USER_REQUEST>\n…\n</USER_REQUEST>\n<ADDITIONAL_METADATA>…".
  const content = decodeJsonPrefix(raw), start = /^<USER_REQUEST>\n?/.exec(content);
  const text = start ? content.slice(start[0].length).split(/\n?<\/USER_REQUEST>/)[0] : content;
  return { prompt: opening(text), command: /^\/compact(?:\s|$)/.test(text.trim()) };
}

/** The output of AGY_TURN_INDEX_AWK as the rail's scan: the turns, oldest first, and the compaction it stopped at. */
export function parseAgyTurnIndex(output: string, context: TranslateContext, logicalStart = 0): TurnScan {
  const lines = output.split('\n'), conversation = context.conversation;
  const candidates: { offset: number; timestamp: string; found?: ReturnType<typeof promptOf>; answered: boolean; reply: string }[] = [];
  let compaction: TurnScan['compaction'];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('C\t')) {
      const [, offset, timestamp] = line.split('\t');
      if (/^\d+$/.test(offset)) compaction = { uuid: boundaryId(conversation, +offset), offset: logicalStart + +offset, ...(timestamp && { timestamp }) };
      continue;
    }
    if (!line.startsWith('T\t')) continue;
    const [, offset, timestamp, whole, answered] = line.split('\t');
    const head = lines[++i] ?? '';
    const said = lines[i + 1]?.startsWith('P\t') ? lines[++i].slice(2) : undefined;
    const reply = lines[i + 1]?.startsWith('R\t') ? opening(decodeJsonPrefix(lines[++i].slice(2)).replace(GOAL_MARKER, ' ')) : '';
    if (!/^\d+$/.test(offset)) continue;
    candidates.push({ offset: +offset, timestamp, found: promptOf(head, whole === '1', +offset, context, said), answered: answered === '1', reply });
  }
  // Newest first: what follows a candidate that is no turn (/compact the model did not answer) belongs to the turn
  // before it, its answer and its first reply too (as backend/turn-index.ts does).
  const entries: TurnIndexEntry[] = [];
  let answered = false, reply = '';
  for (let k = candidates.length - 1; k >= 0; k--) {
    const candidate = candidates[k], found = candidate.found;
    answered ||= candidate.answered;
    reply = candidate.reply || reply;
    if (!found || found.command && !answered) continue;
    entries.unshift({ uuid: lineId(conversation, candidate.offset), offset: logicalStart + candidate.offset, ...(candidate.timestamp && { timestamp: candidate.timestamp }),
      prompt: found.prompt, ...(reply && { reply }) });
    answered = false; reply = '';
  }
  return { entries, ...(compaction && { compaction }) };
}

/** The step_index of the earliest line walked by `AGY_TURN_INDEX_AWK` when it stopped before a compaction (used to step into an earlier fork segment). */
export function parseAgyTurnRootStep(output: string): number | undefined {
  for (const line of output.split('\n')) {
    if (!line.startsWith('S\t')) continue;
    const step = Number(line.slice(2).trim());
    if (Number.isSafeInteger(step) && step >= 0) return step;
  }
}
