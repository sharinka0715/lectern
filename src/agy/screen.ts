import { stripTerminalEscapes, type ScreenPreview } from '../core/screen';
import type { NativePermissionScreen } from '../shared/native-permission';
/**
 * Antigravity CLI's terminal, read from a tmux capture (plain text, one row per line).
 *
 * The bottom of the screen is the input box between two full-width rules, the status line
 * under it. Above the box: the busy row (a braille spinner and what agy is doing), the step checklist
 * under it (update_steps), and queued messages ("▸ text (alt+m to send immediately)"); under the box,
 * lists of background tasks and subagents at work. History turns are separated by shorter rules;
 * a prompt row starts with "> ", its reply rows are indented two columns. A dialog (permission,
 * question, folder trust) replaces the box: it ends with a key hint row ("↑/↓ Navigate · …"); so
 * does agy's feedback survey now and then (readSurvey).
 */
export interface AgyComposer {
  /** The draft as shown, prefixes removed; folded pastes stay as agy shows them. */
  text: string;
  empty: boolean;
  /** agy shows a placeholder for a long paste or scrolls a tall box: the text is not all there. */
  folded: boolean;
  /** The grey permission mode hint in the empty box ("Auto mode: … (shift+tab to cycle)"); none in the default mode. */
  modeHint?: 'auto' | 'plan' | 'accept-edits';
  /** The box shows nothing at all: no draft, no hint, no note (the default mode's empty box). */
  bare?: boolean;
}
export interface AgyBusy { label: string; retry?: { attempt: number; max: number } }
export interface AgyDialogOption { number?: number; label: string; focused: boolean }
export interface AgyDialog {
  kind: 'command' | 'create' | 'edit' | 'question' | 'trust' | 'other';
  /** The row above the dialog's rule: "Command", "Create file", "Pending edit", "Question". */
  title: string;
  /** Rows between the rule and the question (the command, the file and its diff). */
  content: string[];
  question: string;
  /** Rows between the question and the options (the trust dialog's explanation). */
  notes: string[];
  options: AgyDialogOption[];
  footer: string;
  /** Where the dialog is on the screen read (row indices): its title row (or its first row) and its key hint row.
   * A key sent to it is bound to these rows (AgyBackend.dialogKey). */
  span: { top: number; footer: number };
  /** True when agy's "Your answer:" write-in field is already open under the options ("enter Submit · esc Back"). */
  writeInOpen?: boolean;
  /** Text currently visible inside the open "Your answer:" field (empty string when blank). */
  writeInText?: string;
}
export interface AgyScreen {
  composer?: AgyComposer;
  busy?: AgyBusy;
  queued: string[];
  /** alt+m sent the queued messages: agy hands them over once the current step ends ("Sending to agent..."). */
  queueSending?: boolean;
  dialog?: AgyDialog;
  /** The last turn on screen ended with agy's "Interrupted" row. */
  interrupted: boolean;
  /** agy's completion list is open under the box (a "/" command or an "@" file being typed). */
  completion?: boolean;
  /** How many background tasks agy lists under the box as running. */
  tasks?: number;
  /** How many subagents at work agy lists under the box. */
  subagents?: number;
  /** Files attached to the draft (an image path pasted alone): "▸ 📎 2 media attached" right above the box. */
  attachments?: number;
  /** Rows of agy's step checklist under the busy row (a turn that tracks its steps with update_steps). */
  steps?: number;
  /** agy's feedback survey in place of the box (readSurvey). */
  survey?: AgySurvey;
}

/** agy ≤1.6.1 put two spaces after the braille spinner; agy 1.6.2+ puts one space ("⣾ Generating..."). */
const SPINNER = /^[\u2800-\u28ff]\s{1,2}(\S.*)$/u;
const QUEUED = /^▸ (.*?)\s*\(alt\+m to send immediately\)$/u;
/** agy 1.5.29 puts the alt+m hint on the last queued message only; the ones above are a bare "▸ text" (a message of
 * several lines shows its first, a long one ends in "..."), as are all of them once alt+m sent them, with
 * "  ⎿  Sending to agent..." under them until the current step ends and they go in. */
const QUEUED_ROW = /^▸ (?!📎 )(.+)$/u;
const QUEUE_SENDING = /^ {2}⎿ {2}Sending to agent\.\.\.$/u;
/** The draft's attachments, and a tip agy shows under the busy row: neither ends the rows above the box. */
const ATTACHED = /^\s*▸ 📎 (\d+) media attached\b/u;
const TIP = /^└ Tip: /u;
const RULE = /^─+$/u;
/** agy's live step checklist (1.5.27, a turn that tracks its steps with update_steps), right under the busy row (whose
 * label then starts "N/M steps · "), queued messages below it: "  ⎿  ✓ step" first, "     ● step" for the rest; ✓ done,
 * ● in progress, ○ pending, ✗ failed, – skipped; "⋮ 2 earlier" and "⋮ 3 more" stand for the steps a list past seven
 * leaves out. Not reply text. */
const STEP_FIRST = /^ {2}⎿ {2}[✓●○✗–⋮] \S/u;
const STEP_ROW = /^ {5}[✓●○✗–⋮] \S/u;
/** The first row of the step checklist that ends at row `at`, if one does. */
function checklistFrom(lines: string[], at: number): number | undefined {
  let index = at;
  while (index >= 0 && STEP_ROW.test(lines[index])) index--;
  return index >= 0 && STEP_FIRST.test(lines[index]) ? index : undefined;
}
interface StatusRows { top: number; busy?: number; queued: string[]; queueTop?: number; sending?: boolean; attachments?: number; steps?: number }
/** The rows agy keeps between the turn and the box (whose top rule is row `above`), bottom up: the draft's attachments,
 * queued messages, a tip, the step checklist, and the busy row over them. `top`: the first of them (the turn ends
 * above it); `busy`: the busy row's index, when there is one; `steps`: the checklist's rows. */
function statusRows(lines: string[], above: number): StatusRows {
  const queued: string[] = [];
  let attachments: number | undefined, steps: number | undefined, queueTop: number | undefined, sending = false;
  // Within the queue: a bare "▸ " row belongs to it only right above its hinted row or its "Sending" row (a collapsed
  // thought in the turn reads "▸ Thought for 1s" too).
  let inQueue = false;
  let index = above - 1;
  for (; index >= 0; index--) {
    const attached = ATTACHED.exec(lines[index]);
    if (attached) { attachments ??= Number(attached[1]); inQueue = false; continue; }
    if (TIP.test(lines[index])) { inQueue = false; continue; }
    if (!queued.length && !sending && QUEUE_SENDING.test(lines[index])) { sending = inQueue = true; continue; }
    const match = QUEUED.exec(lines[index]) ?? (inQueue ? QUEUED_ROW.exec(lines[index]) : null);
    if (match) { queued.unshift(match[1]); queueTop = index; inQueue = true; continue; }
    inQueue = false;
    const first = steps === undefined ? checklistFrom(lines, index) : undefined;
    if (first === undefined) break;
    steps = index - first + 1;
    index = first;
  }
  const busy = index >= 0 && SPINNER.test(lines[index]) ? index : undefined;
  return { top: busy ?? index + 1, ...(busy !== undefined && { busy }), queued, ...(queueTop !== undefined && { queueTop }), ...(sending && { sending }), ...(attachments !== undefined && { attachments }), ...(steps && { steps }) };
}
/** agy's running background tasks, listed under the box above a rule of their own: "  ● [18:07:27] command running",
 * and "  ↓ 1 more" past the fourth; its running subagents the same way: "  ● Agent(self: Helper) · Model  Generating · 9s".
 * Wrapped continuation lines of a task or subagent row stay inside the list rather than invalidating the whole box. */
const TASK_ROW = /^ {2}[●○◷⏱↻] \[\d{1,2}:\d{2}(?::\d{2})?\] \S/u;
const TASK_MORE = /^ {2}↓ \d+ more$/u;
const SUBAGENT_ROW = /^ {2}\S Agent\([^)]*\)/u;
const FOOTER_TASKS = /(?:^|·)\s*(\d+)\s+task(?:\(s\)|s)?\s*·\s*\/tasks\b/u;
const FOOTER_SUBAGENTS = /(?:^|·)\s*(\d+)\s+subagent(?:\(s\)|s)?(?:\s*·\s*\/agents)?\b/u;
function listRows(rows: string[]): boolean {
  if (!rows.length || rows.some(row => /^>(?: |$)/u.test(row) || RULE.test(row))) return false;
  let seenItem = false;
  for (const row of rows) {
    if (TASK_ROW.test(row) || SUBAGENT_ROW.test(row)) { seenItem = true; continue; }
    if (TASK_MORE.test(row)) continue;
    if (seenItem && row.trim() && !/^\s*(?:Keyboard:|Tasks$|Agent Backgrounded$)/u.test(row)) continue;
    return false;
  }
  return seenItem;
}
/** The rows of the box's rules among the wide ones: the last two, or the two above the lists under the box; `listed`:
 * those lists' rows. */
function boxRules(lines: string[], wide: number[]): { top: number; bottom: number; listed: string[] } {
  let end = wide.length - 1;
  const listed: string[] = [];
  for (; end >= 2 && listRows(lines.slice(wide[end - 1] + 1, wide[end])); end--) listed.unshift(...lines.slice(wide[end - 1] + 1, wide[end]));
  return { top: wide[end - 1], bottom: wide[end], listed };
}

/** What agy's screen says it is doing: a dialog waits, the spinner row works, the box (or the survey over it) alone is idle. */
export function agyScreenStatus(screen: AgyScreen): 'waiting' | 'working' | 'idle' | 'unknown' {
  return screen.dialog ? 'waiting' : screen.busy ? 'working' : screen.composer || screen.survey ? 'idle' : 'unknown';
}

/** agy's feedback survey ("How's the CLI experience so far? Help us improve:", sampled now and then, its options
 * keys 1–3 and 0 to dismiss), in place of the box. Read only at the bottom of a screen without the box or a dialog
 * (the same words in the conversation are not it); Lectern dismisses it with 0 (AgyBackend.dismissSurvey). */
const SURVEY = /How['’]s the CLI experience so far\?/u;
/** How many rows at the bottom of the screen the survey's question may be in. */
const SURVEY_ROWS = 8;
export interface AgySurvey {
  /** Rows from its question to the bottom of the screen read: the 0 sent to dismiss it is bound to these (dialogKey). */
  span: { top: number; footer: number };
}
export function readSurvey(lines: string[]): AgySurvey | undefined {
  for (let at = lines.length - 1; at >= Math.max(0, lines.length - SURVEY_ROWS); at--) {
    if (!SURVEY.test(lines[at])) continue;
    // Its options: keys 1 to 3 and 0, on the question's row or under it. agy's box below it (a panel under the box hides
    // the box from parseAgyScreen) or a panel's key hints ("Keyboard: ↑/↓ Navigate …") mean the words are another's.
    const rows = lines.slice(at), wide = (row?: string) => !!row && RULE.test(row) && [...row].length >= 80;
    if (rows.some((row, index) => /^\s*Keyboard: /u.test(row) || wide(row) && /^>( |$)/u.test(rows[index + 1] ?? '') && wide(rows[index + 2])))
      return undefined;
    const options = rows.join('\n').replace(SURVEY, '');
    return /(?:^|[^\d.:])1(?!\d|[.:]\d)/u.test(options) && /(?:^|[^\d.:])0(?!\d|[.:]\d)/u.test(options)
      ? { span: { top: at, footer: lines.length - 1 } } : undefined;
  }
}

export function screenLines(screen: string): string[] {
  const lines = screen.replace(/\r/g, '').split('\n').map(line => line.replace(/\s+$/u, ''));
  while (lines.length && !lines[lines.length - 1]) lines.pop();
  return lines;
}
/** Rows of rule characters as wide as the box (the history's turn rules are about half as wide). */
function wideRules(lines: string[]): number[] {
  const widths = lines.filter(line => RULE.test(line)).map(line => [...line].length);
  const widest = Math.max(0, ...widths);
  return lines.flatMap((line, index) => RULE.test(line) && [...line].length >= Math.max(80, widest - 2) ? [index] : []);
}

/** A tall draft scrolls in the box: "↑ N more lines" over it (the cursor near its end, as after Up took the queue back),
 * "↓ N more lines" under it (the cursor near its start). */
const FOLD = /^[↑↓] \d+ more lines?$/u;
// "[Pasted text #1 +40 lines]"; agy 1.5.29 also folds a long single line: "[Pasted text #1 2640 chars]".
const PASTED = /\[Pasted text #\d+(?: \+\d+ lines?| \d+ chars?)?\]/u;

/** The grey hint agy shows in an empty box for the permission mode (none in the default mode). */
const MODE_HINT = /^(Auto|Plan|Accept-edits) mode: .*\(shift\+tab to cycle\)$/u;
/** The grey note in an empty box after attaching an image agy converted ("GIF converted to PNG (first frame only) — …"). */
const CONVERTED_HINT = /^[A-Za-z0-9]+ converted to [A-Za-z0-9]+ \(.*\) — /u;
function readComposer(rows: string[]): AgyComposer | undefined {
  if (!rows.length || !/^>( |$)/u.test(rows[0])) return undefined;
  if (rows.length === 1) {
    const shown = rows[0].slice(2).trim(), hint = MODE_HINT.exec(shown);
    if (hint) return { text: '', empty: true, folded: false, modeHint: hint[1].toLowerCase() as AgyComposer['modeHint'] };
    if (CONVERTED_HINT.test(shown)) return { text: '', empty: true, folded: false };
    if (!shown) return { text: '', empty: true, folded: false, bare: true };
  }
  let folded = false;
  const text = rows.flatMap((row, index) => {
    const body = index === 0 ? row.slice(2) : row.startsWith('  ') ? row.slice(2) : row;
    if (FOLD.test(body.trim())) { folded = true; return []; }
    if (PASTED.test(body)) folded = true;
    return [body];
  }).join('\n');
  return { text, empty: !text.trim() && !folded, folded };
}

/** The rows alt+m acts on (send the queue now): the queued messages through the box's bottom rule, the box empty; none
 * when nothing is queued or a dialog or survey is up. */
export function queueSpan(screen: string): { top: number; footer: number } | undefined {
  const lines = screenLines(screen);
  const wide = wideRules(lines);
  if (wide.length < 2) return undefined;
  const { top, bottom } = boxRules(lines, wide);
  if (bottom <= top || !readComposer(lines.slice(top + 1, bottom))?.empty) return undefined;
  const rows = statusRows(lines, top);
  return rows.queueTop === undefined ? undefined : { top: rows.queueTop, footer: bottom };
}

/** Bind draft edits to the box and its attachment row, excluding the spinner and streamed reply. */
export function composerSpan(screen: string): { top: number; footer: number } | undefined {
  const lines = screenLines(screen);
  const wide = wideRules(lines);
  if (wide.length < 2) return undefined;
  const { top, bottom } = boxRules(lines, wide);
  if (bottom <= top || !readComposer(lines.slice(top + 1, bottom))) return undefined;
  return { top: top > 0 && ATTACHED.test(lines[top - 1]) ? top - 1 : top, footer: bottom };
}

/** Terminal cells a row takes: East Asian wide and emoji characters count two. */
function cells(text: string): number {
  let count = 0;
  for (const char of text) count += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u.test(char) ? 2 : 1;
  return count;
}
/** The box shows its draft whole and as typed: nothing scrolled out or folded into a placeholder, and no row agy may
 * have wrapped. agy wraps a line at a space when the next word does not fit (a long word at the box's edge), so a row
 * break is a newline of the draft only where the next row's first word would have fitted on the row (with a margin). */
export function composerWhole(screen: string): boolean {
  const lines = screenLines(screen);
  const wide = wideRules(lines);
  if (wide.length < 2) return false;
  const { top, bottom } = boxRules(lines, wide);
  const rows = lines.slice(top + 1, bottom), box = readComposer(rows);
  if (!box || box.folded) return false;
  // Text columns: the rule's width less the two of the "> " prefix and one agy keeps free.
  const width = [...lines[top]].length - 3;
  const texts = rows.map((row, index) => index === 0 || row.startsWith('  ') ? row.slice(2) : row);
  return texts.every((row, index) => index === texts.length - 1 || cells(row) + 1 + cells(texts[index + 1].trimStart().split(' ')[0]) <= width - 2);
}

export function parseAgyScreen(screen: string): AgyScreen {
  const lines = screenLines(screen);
  const wide = wideRules(lines);
  const result: AgyScreen = { queued: [], interrupted: false };
  // Background tasks still running and subagents at work are listed between the box's bottom rule and one more.
  const { top, bottom, listed } = boxRules(lines, wide);
  const tasks = listed.reduce((count, row) => count + (TASK_ROW.test(row) ? 1 : TASK_MORE.test(row) ? Number(/\d+/.exec(row)?.[0] ?? 0) : 0), 0);
  const subagents = listed.filter(row => SUBAGENT_ROW.test(row)).length;
  if (tasks) result.tasks = tasks;
  if (subagents) result.subagents = subagents;
  const last = wide[wide.length - 1];
  let above = lines.length;
  // Under the box: the hint row, or agy's completion list ("> /fork  Create a branch…" rows, then
  // "↑/↓ Navigate · enter Select · tab Complete"), which is not a dialog.
  const completion = wide.length >= 2 && lines.slice(bottom + 1).some(line => /↑\/↓ Navigate\b.*\btab Complete\b/iu.test(line));
  if (wide.length >= 2 && bottom > top && (lines.length - last <= 3 || completion)) {
    result.composer = readComposer(lines.slice(top + 1, bottom));
    if (result.composer) above = top;
    if (result.composer && completion) result.completion = true;
  }
  if (result.composer && last !== undefined) {
    for (const line of lines.slice(last + 1)) {
      const footerTasks = Number(FOOTER_TASKS.exec(line)?.[1] ?? 0);
      const footerSubagents = Number(FOOTER_SUBAGENTS.exec(line)?.[1] ?? 0);
      if (footerTasks > (result.tasks ?? 0)) result.tasks = footerTasks;
      if (footerSubagents > (result.subagents ?? 0)) result.subagents = footerSubagents;
    }
  }
  if (!result.composer) result.dialog = readDialog(lines);
  if (!result.composer && !result.dialog) {
    result.survey = readSurvey(lines);
    // The busy row (a reply still runs) is above the survey and the rule over it.
    if (result.survey) for (above = result.survey.span.top; above > 0 && RULE.test(lines[above - 1]);) above--;
  }
  // Busy row (with the step checklist under it) and queued messages sit right above the box.
  const rows = statusRows(lines, above);
  result.queued = rows.queued;
  if (rows.sending) result.queueSending = true;
  if (rows.attachments !== undefined) result.attachments = rows.attachments;
  const spinner = rows.busy !== undefined && (result.composer || result.survey) ? SPINNER.exec(lines[rows.busy]) : null;
  if (spinner) {
    const label = spinner[1].trim();
    const retry = /\(attempt (\d+)\/(\d+)\)/u.exec(label);
    result.busy = { label, ...(retry && { retry: { attempt: +retry[1], max: +retry[2] } }) };
  }
  if (rows.steps) result.steps = rows.steps;
  const history = lines.slice(0, Math.max(0, spinner ? rows.busy! : rows.top));
  const lastPrompt = history.reduce((found, line, at) => /^> /u.test(line) ? at : found, -1);
  result.interrupted = lastPrompt >= 0 && history.slice(lastPrompt).some(line => /^\s*⎿\s+Interrupted\b/u.test(line));
  return result;
}

const FOOTER = /↑\/↓ Navigate\b/iu;
const WRITE_IN_LABEL = /^\s*Your answer:\s*$/u;
const WRITE_IN_FOOTER = /^\s*enter Submit\b/iu;
const QUESTION_HEADER = /^Question \d+\/\d+:/u;
const QUESTION_END = /[?？]$/u;
/** The row a dialog asks its question in. */
const QUESTION = /[?？]$|^Question \d+\/\d+:/u;
const OPTION = /^(>| ) (?:(\d+)\. )?(\S.*)$/u;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uffef]/u;

/** Joins terminal-wrapped rows of one paragraph: preserves spaces across word wraps, omits them across mid-CJK wraps. */
function joinWrapped(rows: readonly string[]): string {
  let out = '';
  for (const raw of rows) {
    const part = raw.trim();
    if (!part) continue;
    if (!out) { out = part; continue; }
    out += CJK.test(out.slice(-1)) && CJK.test(part[0]) ? part : ` ${part}`;
  }
  return out;
}

function joinParagraphs(rows: readonly string[]): string {
  const paragraphs: string[][] = [[]];
  for (const row of rows) {
    const trimmed = row.trim();
    if (trimmed) paragraphs[paragraphs.length - 1].push(trimmed);
    else if (paragraphs[paragraphs.length - 1].length) paragraphs.push([]);
  }
  return paragraphs.map(joinWrapped).filter(Boolean).join('\n');
}

function dialogKind(question: string): AgyDialog['kind'] {
  if (/^Run this command\?/u.test(question)) return 'command';
  if (/^Allow creation of this file\?/u.test(question)) return 'create';
  if (/^Accept this file edit\?/u.test(question)) return 'edit';
  if (QUESTION_HEADER.test(question)) return 'question';
  if (/^Do you trust the contents of this project\?/u.test(question)) return 'trust';
  return 'other';
}

/** A dialog in place of the box: options with a focus marker above agy's key hint row (or an open "Your answer:" write-in field). */
export function readDialog(lines: string[]): AgyDialog | undefined {
  let footerAt = -1, writeInOpen = false, writeInText: string | undefined;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 4); i--) if (FOOTER.test(lines[i])) { footerAt = i; break; }
  let optionsEnd = footerAt - 1;
  if (footerAt < 0) {
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 4); i--) if (WRITE_IN_FOOTER.test(lines[i])) { footerAt = i; break; }
    if (footerAt < 0) return undefined;
    let labelAt = -1;
    for (let i = footerAt - 1; i >= Math.max(0, footerAt - 12); i--) if (WRITE_IN_LABEL.test(lines[i])) { labelAt = i; break; }
    if (labelAt < 0) return undefined;
    writeInOpen = true;
    writeInText = lines.slice(labelAt + 1, footerAt).map(row => row.trim()).join('\n').trim();
    optionsEnd = labelAt - 1;
  }
  const options: AgyDialogOption[] = [];
  let at = optionsEnd;
  while (at >= 0 && !lines[at].trim()) at--;
  // A long option wraps onto rows of its own at the left edge ("…sleep" / "1; done'"): such rows count as the rest of
  // the option above them; those with none above are the dialog's (notes). The question ends the options.
  let wrapped: string[] = [];
  for (; at >= 0; at--) {
    const match = OPTION.exec(lines[at]);
    if (!match && /^\S/u.test(lines[at]) && !RULE.test(lines[at]) && !QUESTION.test(lines[at].trim()) && wrapped.length < 20) { wrapped.unshift(lines[at].trim()); continue; }
    if (!match || RULE.test(lines[at].trim())) break;
    options.unshift({ ...(match[2] && { number: +match[2] }), label: joinWrapped([match[3].trim(), ...wrapped]), focused: match[1] === '>' });
    wrapped = [];
  }
  at += wrapped.length;
  if (!options.length || options.filter(option => option.focused).length !== 1) return undefined;
  let bodyEnd = at;
  while (bodyEnd >= 0 && !lines[bodyEnd].trim()) bodyEnd--;
  if (bodyEnd < 0) return undefined;
  let ruleAt = -1;
  for (let i = bodyEnd; i >= Math.max(0, bodyEnd - 60); i--) if (RULE.test(lines[i])) { ruleAt = i; break; }
  const floor = ruleAt >= 0 ? ruleAt + 1 : Math.max(0, bodyEnd - 20);
  const title = ruleAt > 0 ? lines[ruleAt - 1].trim() : '';
  // agy's ask_question dialog ("Question N/M: ...") can wrap across several rows, end with a full-width "？",
  // or carry no question mark at all: join the whole block instead of splitting wrapped rows into notes/content.
  let questionHeader = -1;
  if (ruleAt <= 0 || title === 'Question') {
    for (let i = bodyEnd; i >= floor; i--) if (QUESTION_HEADER.test(lines[i].trim())) { questionHeader = i; break; }
  }
  let questionAt = questionHeader, question: string, notes: string[];
  if (questionHeader >= 0) {
    question = joinParagraphs(lines.slice(questionHeader, bodyEnd + 1));
    notes = [];
  } else {
    for (let i = bodyEnd; i >= Math.max(floor, bodyEnd - 4); i--) if (QUESTION_END.test(lines[i].trim())) { questionAt = i; break; }
    if (questionAt < 0) return undefined;
    question = lines[questionAt].trim();
    if (ruleAt < 0) {
      for (let i = questionAt - 1; i >= Math.max(0, questionAt - 60); i--) if (RULE.test(lines[i])) { ruleAt = i; break; }
    }
    notes = lines.slice(questionAt + 1, at + 1).map(line => line.trim()).filter(Boolean);
  }
  const start = ruleAt >= 0 ? ruleAt + 1 : Math.max(0, questionAt - 30);
  const resolvedTitle = ruleAt > 0 ? lines[ruleAt - 1].trim() : '';
  return { kind: dialogKind(question), title: resolvedTitle, content: lines.slice(start, questionAt).filter(line => line.trim()),
    question, notes, options, footer: lines[footerAt].trim(),
    span: { top: ruleAt > 0 ? ruleAt - 1 : start, footer: footerAt },
    ...(writeInOpen && { writeInOpen: true, writeInText }) };
}

/** agy draws history prompt rows bold blue; reply rows have no style of their own. */
function promptStyled(line: string): boolean {
  // eslint-disable-next-line no-control-regex
  const lead = /^(?:\x1b\[[0-9;:]*m)+/u.exec(line)?.[0] ?? '';
  const codes = new Set(lead.replace(/\x1b\[|m/gu, ';').split(';').filter(Boolean));
  return codes.has('1') && codes.has('34');
}

export interface AgyTurnOnScreen {
  /** The last prompt on screen, as drawn (prefixes removed). */
  prompt: string;
  /** Its reply's text rows, paragraphs between tools and thoughts joined by a blank line. */
  text: string;
  /** Whether a tool or thought row came after the last text: the shown text may be all there is so far. */
  afterTool: boolean;
}

/** The last turn above the busy row and the box, read from a capture with styles (-e). */
export function agyLastTurn(styled: string): AgyTurnOnScreen | undefined {
  const raw = styled.replace(/\r/g, '').split('\n');
  const plain = raw.map(line => stripTerminalEscapes(line).replace(/\s+$/u, ''));
  const parsed = parseAgyScreen(plain.join('\n'));
  // The turn ends above the busy row, queued rows and the box's top rule (or the dialog).
  let end = plain.length;
  const wide = wideRules(plain);
  if (parsed.composer && wide.length >= 2) end = boxRules(plain, wide).top;
  // The busy row, the step checklist under it, queued messages, a tip and attachments are no reply text.
  if (parsed.composer) end = statusRows(plain, end).top;
  while (end > 0 && (!plain[end - 1] || [SPINNER, QUEUED, ATTACHED, TIP].some(row => row.test(plain[end - 1])))) end--;
  let start = -1;
  for (let i = end - 1; i >= 0; i--) if (/^> /u.test(plain[i]) && promptStyled(raw[i])) { start = i; break; }
  if (start < 0) return undefined;
  let promptEnd = start + 1;
  while (promptEnd < end && promptStyled(raw[promptEnd])) promptEnd++;
  const prompt = plain.slice(start, promptEnd).map((line, index) => index === 0 ? line.slice(2) : line.replace(/^ {2}/u, '')).join('\n');
  const segments: string[][] = [[]];
  let afterTool = false;
  for (const line of plain.slice(promptEnd, end)) {
    if (RULE.test(line)) break;
    const text = line.startsWith('  ') && !/^\s*⎿/u.test(line);
    if (text || (!line && segments[segments.length - 1].length)) { segments[segments.length - 1].push(line.replace(/^ {2}/u, '')); afterTool = false; }
    else if (line) { if (segments[segments.length - 1].length) segments.push([]); afterTool = true; }
  }
  const text = segments.map(rows => rows.join('\n').trim()).filter(Boolean).join('\n\n');
  return { prompt, text, afterTool };
}

/** An agy dialog as Lectern's permission card shows it. Tool dialogs are permission dialogs; folder trust
 * and questions use the common layout. A question's "Write-in..." takes a typed answer (the card asks for it). */
export function agyPermissionScreen(dialog: AgyDialog): NativePermissionScreen {
  const tool = dialog.kind === 'command' || dialog.kind === 'create' || dialog.kind === 'edit';
  return { ...(!tool && { kind: 'native-dialog' as const }), title: dialog.title, subtitle: [], content: dialog.content, question: dialog.question,
    options: dialog.options.map((option, index) => ({ number: option.number ?? index + 1, label: option.label, focused: option.focused,
      ...(/^Write-in\b/u.test(option.label) && { writeIn: true }) })),
    footer: dialog.footer, ...(dialog.notes.length && { notice: dialog.notes }), ...(/\besc\b/iu.test(dialog.footer) && { escape: 'cancel' }) };
}
/** agy's answer field after Enter on "Write-in...": "Your answer:" and what is typed below it, above "enter Submit". */
export function writeInField(screen: string): string | undefined {
  const rows = screen.replace(/\n$/, '').split('\n');
  const last = (test: RegExp, from = rows.length - 1) => { for (let i = from; i >= 0; i--) if (test.test(rows[i])) return i; return -1; };
  const footer = last(WRITE_IN_FOOTER), label = footer > 0 ? last(WRITE_IN_LABEL, footer - 1) : -1;
  if (label < 0 || footer <= label) return;
  return rows.slice(label + 1, footer).map(row => row.trim()).join('\n').trim();
}
/** Finds the starting row of `question` (single-line or wrapped multi-line Question N/M block) above `label` in a write-in screen. */
export function writeInQuestionTop(rows: readonly string[], label: number, question: string): number {
  for (let i = label - 1; i >= 0; i--) if (rows[i].trim() === question) return i;
  let at = label - 1;
  while (at >= 0 && !rows[at].trim()) at--;
  let wrapped = 0;
  for (; at >= 0; at--) {
    if (OPTION.test(rows[at]) && !RULE.test(rows[at].trim())) { wrapped = 0; continue; }
    if (/^\S/u.test(rows[at]) && !RULE.test(rows[at]) && !QUESTION.test(rows[at].trim()) && wrapped < 20) { wrapped++; continue; }
    break;
  }
  at += wrapped;
  while (at >= 0 && !rows[at].trim()) at--;
  if (at < 0) return -1;
  let ruleAt = -1;
  for (let i = at; i >= Math.max(0, at - 60); i--) if (RULE.test(rows[i])) { ruleAt = i; break; }
  const floor = ruleAt >= 0 ? ruleAt + 1 : Math.max(0, at - 20);
  for (let i = at; i >= floor; i--) {
    if (QUESTION_HEADER.test(rows[i].trim()) && joinParagraphs(rows.slice(i, at + 1)) === question) return i;
  }
  return -1;
}
/** Whether a dialog on screen is still the one a card was made from. */
export function sameDialog(dialog: AgyDialog, screen: Pick<NativePermissionScreen, 'question' | 'options'>): boolean {
  return dialog.question === screen.question && dialog.options.length === screen.options.length
    && dialog.options.every((option, index) => option.label === screen.options[index].label);
}

/** What the screen shows of the current turn's reply (MessageDisplay.ingestPreview): only below the prompt
 * the turn was sent with, so another turn's text is never taken for it. */
export function agyPreview(screen: AgyScreen, lastTurn: AgyTurnOnScreen | undefined, userText: string): ScreenPreview {
  const status = screen.dialog ? 'waiting' : screen.busy ? 'working' : 'idle';
  const flat = (text: string) => text.replace(/\s+/gu, '');
  const anchored = !!lastTurn && !!userText && flat(lastTurn.prompt) === flat(userText);
  return anchored ? { text: lastTurn!.text, anchored, status, reason: 'prompt-anchor' } : { text: '', anchored: false, status, reason: 'missing-anchor-and-overlap' };
}

/** `from`: a long rewind list shows a window of it ("[8-15 of 15 items]"), from that item; 1 when it all shows. */
export interface AgyMenu { title: string; rows: { label: string; focused: boolean; current: boolean }[]; from?: number }
/** A list panel in place of the box ("Switch Model": Search, rows, "Keyboard: ↑/↓ Navigate …"). */
export function parseAgyMenu(screen: string, title: string): AgyMenu | undefined {
  const lines = screenLines(screen);
  const top = lines.lastIndexOf(title);
  if (top < 0) return undefined;
  const footer = lines.findIndex((line, index) => index > top && /^Keyboard: .*↑\/↓ Navigate/iu.test(line.trim()));
  if (footer < 0) return undefined;
  const rows = lines.slice(top + 1, footer).flatMap(line => {
    if (!line.trim() || RULE.test(line.trim()) || /^\s*Search:/u.test(line) || /^\s*\[\d+-\d+ of \d+ items?\]$/u.test(line)) return [];
    const match = /^(>| ) (\S.*?)( \(current\))?$/u.exec(line);
    return match ? [{ label: match[2].trim(), focused: match[1] === '>', current: !!match[3] }] : [];
  });
  return rows.length && rows.filter(row => row.focused).length === 1 ? { title, rows } : undefined;
}

/** agy's rewind list ("Rewind Conversation"): one row per input on the branch (prompts and slash commands,
 * oldest first, each followed by a time row), then "(current)". */
export function parseAgyRewindMenu(screen: string): AgyMenu | undefined {
  const lines = screenLines(screen);
  let top = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/^Rewind Conversation\b/u.test(lines[i])) { top = i; break; }
  if (top < 0) return undefined;
  const footer = lines.findIndex((line, index) => index > top && /^Keyboard: .*↑\/↓ Navigate/iu.test(line.trim()));
  if (footer < 0) return undefined;
  // A long list shows a window of it and "[8-15 of 15 items]" under it.
  let from = 1;
  const rows = lines.slice(top + 1, footer).flatMap(line => {
    const window = /^\s*\[(\d+)-\d+ of \d+ items?\]$/u.exec(line);
    if (window) { from = Number(window[1]); return []; }
    const match = /^(>| ) (\S.*)$/u.exec(line);
    return match ? [{ label: match[2].trim(), focused: match[1] === '>', current: match[2].trim() === '(current)' }] : [];
  });
  return rows.length && rows.filter(row => row.focused).length === 1 ? { title: 'Rewind Conversation', rows, from } : undefined;
}
/** Whether a rewind row is the prompt `text`. agy 1.5.29 shows a prompt on one row, its lines joined with spaces
 * (a blank line leaves two), and cuts a long one with "..." (earlier: its first line, cut with "…"); compared without
 * whitespace. A /compact row is one of agy's that Lectern does not list (it reads as a command, transcript.ts);
 * `/goal …` and other typed commands are prompts in both lists. */
export function rewindRowIs(label: string, text: string): boolean {
  const flat = (value: string) => value.replace(/\s+/gu, '');
  const cut = /(?:\.\.\.|…)$/u.exec(label.trimEnd());
  const shown = flat(cut ? label.trimEnd().slice(0, -cut[0].length) : label);
  const whole = flat(text), first = flat(text.split('\n')[0]);
  return cut ? shown.length > 0 && whole.startsWith(shown) : shown === whole || shown === first;
}
export const rewindCommandRow = (label: string) => /^\/compact(?:\s|…|$)/u.test(label);

export interface AgyBtw {
  question: string;
  answer: string[];
  expanded: boolean;
  complete: boolean;
  /** True while agy is actively generating or running tools ("<spinner> ... (Enter/Esc to cancel)"). */
  answering?: boolean;
  /** True when agy collapsed a long answer ("... (truncated) — Tab to expand ..."). */
  truncated?: boolean;
  /** Exact 1-based line range when an expanded answer scrolls ("↑/↓ to scroll (start-end of total)"). */
  scroll?: { start: number; end: number; total: number };
  /** Error message when agy failed ("Error: ..." + "Press Enter/Esc to dismiss"). */
  error?: string;
}
const AGY_BTW_ANSWERING = /^[\u2800-\u28ff]\s+\S.*\(Enter\/Esc to cancel\)$/iu;
const AGY_BTW_SCROLL = /^↑\/↓ to scroll \((\d+)-(\d+) of (\d+)\)\s*—\s*Tab to (expand|collapse)(?:\s*·\s*.*)?\s*·\s*Enter\/Esc to dismiss$/iu;
const AGY_BTW_TRUNCATED = /^\.\.\.\s*\(truncated\)\s*—\s*Tab to (expand|collapse)(?:\s*·\s*.*)?\s*·\s*Enter\/Esc to dismiss$/iu;
const AGY_BTW_TAB = /^Tab to (expand|collapse)(?:\s*·\s*.*)?\s*·\s*Enter\/Esc to dismiss$/iu;
const AGY_BTW_DISMISS = /^Press Enter\/Esc to dismiss$/iu;
/** agy's /btw answer, drawn above the box behind a bar: "┃ /btw question" (which may wrap), a blank bar row,
 * the answer (indented two more, or "Error: ..."), then a status/key-hint footer row. */
export function parseAgyBtw(screen: string): AgyBtw | undefined {
  const lines = screenLines(screen);
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/^ ┃ \/btw\b/u.test(lines[i])) { start = i; break; }
  if (start < 0) return undefined;
  const rawRows: string[] = [];
  let answering = false, expanded = false, truncated = false, hasDismiss = false, scroll: AgyBtw['scroll'];
  for (const line of lines.slice(start + 1)) {
    if (!/^ ┃/u.test(line)) break;
    const body = line.replace(/^ ┃ ?/u, ''), trimmed = body.trim();
    if (AGY_BTW_ANSWERING.test(trimmed)) { answering = true; break; }
    const scrollMatch = AGY_BTW_SCROLL.exec(trimmed);
    if (scrollMatch) {
      hasDismiss = true; expanded = scrollMatch[4].toLowerCase() === 'collapse';
      scroll = { start: +scrollMatch[1], end: +scrollMatch[2], total: +scrollMatch[3] };
      break;
    }
    const truncMatch = AGY_BTW_TRUNCATED.exec(trimmed);
    if (truncMatch) { hasDismiss = true; truncated = truncMatch[1].toLowerCase() === 'expand'; expanded = truncMatch[1].toLowerCase() === 'collapse'; break; }
    const tabMatch = AGY_BTW_TAB.exec(trimmed);
    if (tabMatch) { hasDismiss = true; expanded = tabMatch[1].toLowerCase() === 'collapse'; break; }
    if (AGY_BTW_DISMISS.test(trimmed)) { hasDismiss = true; break; }
    rawRows.push(body);
  }
  const questionParts = [lines[start].replace(/^ ┃ \/btw\s*/u, '').trimEnd()];
  let bodyStart = 0;
  while (bodyStart < rawRows.length && rawRows[bodyStart].trim() && !rawRows[bodyStart].startsWith('  ') && !/^Error:/u.test(rawRows[bodyStart])) {
    questionParts.push(rawRows[bodyStart].trimEnd());
    bodyStart++;
  }
  if (bodyStart < rawRows.length && !rawRows[bodyStart].trim()) bodyStart++;
  const answer = rawRows.slice(bodyStart).map(row => row.replace(/^ {2}/u, ''));
  if (!scroll) while (answer.length && !answer.at(-1)!.trim()) answer.pop();
  const joined = answer.join('\n').trim();
  const error = hasDismiss && /^Error:\s*/u.test(joined) ? joined.replace(/^Error:\s*/u, '') : undefined;
  const question = questionParts.map(p => p.trim()).filter(Boolean).join(' ');
  return {
    question, answer, expanded, complete: hasDismiss && (!!error || answer.length > 0),
    ...(answering && { answering }), ...(truncated && { truncated }), ...(scroll && { scroll }), ...(error && { error }),
  };
}
