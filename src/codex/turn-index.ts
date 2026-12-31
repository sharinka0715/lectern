import type { JsonRecord } from '../core/jsonl';
import { adoptSidechain } from '../core/subagent-records';
import { isTranscriptTurnStart, recordRow } from '../core/transcript-store';
import { t } from '../shared/i18n';
import { decodeJsonPrefix, TURN_HEAD_BYTES, TURN_SNIPPET_BYTES } from '../backend/turn-index';
import { quoteShell as q } from '../backend/transport';
import { turnOpening as opening } from '../shared/turn-opening';
import type { TurnIndexEntry, TurnScan } from '../shared/types';
import { asyncReplyText } from './async-questions';
import { CodexTopology, isInjected, parseLine, recordId, translateLine, type CodexTranslateContext } from './transcript';
import { ZST_COPY } from './read';

/**
 * The turn rail's older turns of a Codex CLI conversation (backend/turn-index.ts does it for Claude Code, agy/turn-index.ts
 * for Antigravity): one pass of POSIX awk (LC_ALL=C) over one rollout file's bytes before the history cursor, on the target.
 * A rollout has no branches (a rewind writes a new file, lineage.ts), so its turns are its prompts in file order: the
 * UserMessage items (every one is a turn of Lectern's, a message sent while a reply ran too, as the conversation shows
 * them; text Codex itself injected is left out in parseCodexTurnIndex), the user's `!` commands (CommandExecution with
 * source user_shell), and a /goal set between turns once the model worked on it (`answered`: an item or a call after it,
 * before the next candidate; transcript.ts writes it as Claude Code's /goal command). The rail goes back to the nearest compaction (a ContextCompaction item): what is printed starts
 * after the last one before the cursor. Lines below FIRST (a subagent's copy of its parent's history) or past TIP (an
 * ordinal; -1: none) are skipped; in a subagent's file (AGENT: its path) a message to it is its task, a turn too. Printed, oldest first:
 *   T <offset> <ordinal> <timestamp> <whole: 1|0> <P|S|G> <answered: 1|0>   then its first HEAD bytes on a line of its own,
 *   P <the first SNIP bytes of its first text (a goal's objective), still JSON-escaped>   for a line longer than HEAD,
 *   R <the first SNIP bytes of the reply's opening: its first final_answer, else its first message, JSON-escaped>   (if any),
 *   C <offset> <ordinal> <timestamp>   when it stopped at a compaction: there is more before it.
 * The envelope's keys come first and in a fixed order ({"timestamp":…,"ordinal":…,"type":…,"payload":{"type":…), an item's
 * type is its first key, and escaped JSON inside strings never matches a key (research/storage.md §2.1).
 */
export const CODEX_TURN_INDEX_AWK = `
function field(s, name,   i, v) {
  i = index(s, "\\"" name "\\":\\""); if (!i) return ""
  v = substr(s, i + length(name) + 4, 64); i = index(v, "\\""); return i ? substr(v, 1, i - 1) : ""
}
function candidate(type,   k) {
  n++; at[n] = sprintf("%.0f", o); num[n] = ord; when[n] = stamp; whole[n] = (len - 1 <= HEAD); kind[n] = type
  top[n] = substr($0, 1, HEAD); said[n] = ""; reply[n] = ""; final[n] = 0; ans[n] = 0
  if (!whole[n] && type == "P" && (k = index($0, "\\"type\\":\\"text\\",\\"text\\":\\""))) said[n] = substr($0, k + 22, SNIP)
  if (!whole[n] && type == "G" && (k = index($0, "\\"objective\\":\\""))) said[n] = substr($0, k + 13, SNIP)
}
{
  len = length($0) + 1
  head = substr($0, 1, 120); ord = -1
  if (match(head, /"ordinal":[0-9]+/)) ord = substr(head, RSTART + 10, RLENGTH - 10) + 0
  if (ord >= FIRST && (TIP < 0 || ord <= TIP) && index($0, "\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"item_completed\\"")) {
    i = index($0, "\\"item\\":{\\"type\\":\\""); t = ""
    if (i) { t = substr($0, i + 16, 24); j = index(t, "\\""); t = j ? substr(t, 1, j - 1) : "" }
    stamp = field(head, "timestamp")
    if (t == "ContextCompaction") { n = 0; stop = sprintf("%.0f\\t%d\\t%s", o, ord, stamp) }
    else if (t == "UserMessage" || (t == "CommandExecution" && index($0, "\\"source\\":\\"user_shell\\""))) candidate((t == "UserMessage") ? "P" : "S")
    else {
      if (n > 0) ans[n] = 1
      if (t == "AgentMessage" && n > 0 && !final[n] && (k = index($0, "\\"text\\":\\""))) {
        f = index($0, "\\"phase\\":\\"final_answer\\"") > 0
        if (reply[n] == "" || f) { reply[n] = substr($0, k + 8, SNIP); final[n] = f }
      }
    }
  } else if (ord >= FIRST && (TIP < 0 || ord <= TIP)) {
    if (index($0, "\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"task_started\\"")) open = 1
    else if (index($0, "\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"task_complete\\"") || index($0, "\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"turn_aborted\\"")) open = 0
    # A goal the user set between turns (/goal): a command, a turn once the model worked on it (transcript.ts goalDrafts).
    else if (!open && index($0, "\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"thread_goal_updated\\"") && index($0, "\\"status\\":\\"active\\",\\"tokensUsed\\":0,\\"timeUsedSeconds\\":0,")) {
      stamp = field(head, "timestamp"); candidate("G")
    # In a subagent's own file, a message to it from another agent is its task: a turn (a prompt there, subagent-records.ts).
    } else if (AGENT != "" && index($0, "\\"type\\":\\"response_item\\",\\"payload\\":{\\"type\\":\\"agent_message\\"") && index($0, "\\"recipient\\":\\"" AGENT "\\"")) {
      stamp = field(head, "timestamp"); candidate("A")
    } else if (n > 0 && index($0, "\\"type\\":\\"response_item\\",\\"payload\\":{\\"type\\":\\"") && (index($0, "\\"payload\\":{\\"type\\":\\"function_call\\"") || index($0, "\\"payload\\":{\\"type\\":\\"custom_tool_call\\""))) ans[n] = 1
  }
  o += len
}
END {
  for (j = 1; j <= n; j++) {
    printf "T\\t%s\\t%d\\t%s\\t%d\\t%s\\t%d\\n%s\\n", at[j], num[j], when[j], whole[j], kind[j], ans[j], top[j]
    if (said[j] != "") printf "P\\t%s\\n", said[j]
    if (reply[j] != "") printf "R\\t%s\\n", reply[j]
  }
  if (stop != "") printf "C\\t%s\\n", stop
}`;

/** The scan of `path` (a shell word) before `cursor.before`; "changed" when the file is no longer the one the cursor read. */
export function codexTurnIndexScript(path: string, cursor: { before: number; inode: string }, options: { first?: number; tip?: number; agentPath?: string; zst?: boolean } = {}): string {
  const inode = cursor.inode.replace(/[^0-9]/g, '');
  // A compressed (.jsonl.zst) file is scanned through zstd when the machine has it ("nozstd": left out, as before): its
  // private copy (read.ts ZST_COPY), made here when there is none, which the older pages of it read next.
  const before = Math.max(0, Math.floor(cursor.before));
  return `${options.zst ? `${ZST_COPY}\n` : ''}f=${path}
[ "$(ls -diL "$f" 2>/dev/null | awk '{print $1}')" = '${inode}' ] || { printf 'changed\\n'; exit 0; }
${options.zst ? `command -v zstd >/dev/null 2>&1 || { printf 'nozstd\\n'; exit 0; }\n` : ''}printf 'ok\\n'
${options.zst ? `if lectern_zcopy "$f" '${inode}'; then head -c ${before} "$zcopy"; else zstd -dc -- "$f" 2>/dev/null | head -c ${before}; fi` : `head -c ${before} "$f"`} | LC_ALL=C awk -v FIRST=${Math.max(0, Math.floor(options.first ?? 0))} -v TIP=${Math.floor(options.tip ?? -1)} -v AGENT=${q((options.agentPath ?? '').replace(/["\\]/g, ''))} -v HEAD=${TURN_HEAD_BYTES} -v SNIP=${TURN_SNIPPET_BYTES} ${q(CODEX_TURN_INDEX_AWK)}`;
}

/** A candidate's prompt as the conversation shows it: a whole line translated as transcript.ts does (left out when it is no
 * turn start there: Codex's own injected text), a longer one by the opening of its text; a `!` command as "! <command>". */
function promptOf(head: string, whole: boolean, kind: string, context: CodexTranslateContext, said?: string): string | undefined {
  if (whole) {
    const line = parseLine({ text: head, offset: 0 }, context.rollout);
    if (!line) return;
    // Inside its turn (a prompt, a `!` command), or between turns (a /goal).
    const topology = new CodexTopology(), turnId = typeof (line.payload as JsonRecord).turn_id === 'string' ? (line.payload as JsonRecord).turn_id as string : '';
    if (kind !== 'G') topology.start(turnId, 'user', true);
    const records = translateLine(line, { ...context, historyStart: undefined }, topology);
    const agent = context.agentId, start = records.map(record => agent ? adoptSidechain(record, agent) : record).find((record): record is JsonRecord => !!record && isTranscriptTurnStart(record, context.sessionId));
    return start ? opening(recordRow(start).text ?? '') : undefined;
  }
  if (kind === 'G') return said === undefined ? undefined : opening(`/goal ${decodeJsonPrefix(said)}`);
  // A long task: its body after "Payload:", or (sealed) what the conversation shows for it.
  if (kind === 'A') { const body = /Payload:\\n([^"]*)/.exec(head)?.[1]; return body ? opening(decodeJsonPrefix(body)) : opening(t('codexTranscript.encryptedTask', { name: /Task name: ([^\\"]*)/.exec(head)?.[1] ?? context.agentPath ?? '' })); }
  if (kind === 'S') {
    const at = /"command":\["[^"\\]*","[^"\\]*","/.exec(head);
    return at ? opening(`! ${decodeJsonPrefix(head.slice(at.index + at[0].length))}`) : undefined;
  }
  const text = said !== undefined ? decodeJsonPrefix(said) : undefined;
  return text === undefined || isInjected(text) ? undefined : opening(asyncReplyText(text) ?? text);
}

/** The output of CODEX_TURN_INDEX_AWK over one rollout file (`context`: how its lines are read, segmentContext) as the
 * rail's scan: the turns, oldest first, with offsets plus `base` (where the file starts in the history: logicalOffset). */
export function parseCodexTurnIndex(output: string, context: CodexTranslateContext, base = 0): TurnScan {
  const lines = output.split('\n'), entries: TurnIndexEntry[] = [];
  let compaction: TurnScan['compaction'];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('C\t')) {
      const [, offset, ordinal, timestamp] = line.split('\t');
      if (/^\d+$/.test(offset) && /^\d+$/.test(ordinal)) compaction = { uuid: `${recordId(context.rollout, +ordinal)}:0`, offset: base + Number(offset), ...(timestamp && { timestamp }) };
      continue;
    }
    if (!line.startsWith('T\t')) continue;
    const [, offset, ordinal, timestamp, whole, kind, answered] = line.split('\t');
    const head = lines[++i] ?? '';
    const said = lines[i + 1]?.startsWith('P\t') ? lines[++i].slice(2) : undefined;
    const reply = lines[i + 1]?.startsWith('R\t') ? opening(decodeJsonPrefix(lines[++i].slice(2))) : '';
    if (!/^\d+$/.test(offset) || !/^\d+$/.test(ordinal)) continue;
    // A /goal is a turn once the model worked on it (MessageDisplay: a command the model did not answer is none).
    const prompt = kind === 'G' && answered !== '1' ? undefined : promptOf(head, whole === '1', kind, context, said);
    if (prompt === undefined) continue;
    const id = recordId(context.rollout, +ordinal);
    entries.push({ uuid: kind === 'P' || kind === 'A' ? id : `${id}:0`, offset: base + Number(offset), ...(timestamp && { timestamp }), prompt, ...(reply && { reply }) });
  }
  return { entries, ...(compaction && { compaction }) };
}
