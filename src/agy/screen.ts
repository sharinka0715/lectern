import type { ScreenPreview } from '../core/screen';
import type { NativePermissionScreen } from '../shared/native-permission';
/**
 * Antigravity CLI's terminal, read from a tmux capture (plain text, one row per line).
 *
 * The bottom of the screen is the input box between two full-width rules, the status line
 * under it. Above the box: the busy row (a braille spinner and what agy is doing) and queued
 * messages ("▸ text (alt+m to send immediately)"). History turns are separated by shorter rules;
 * a prompt row starts with "> ", its reply rows are indented two columns. A dialog (permission,
 * question, folder trust) replaces the box: it ends with a key hint row ("↑/↓ Navigate · …").
 */
export interface AgyComposer {
  /** The draft as shown, prefixes removed; folded pastes stay as agy shows them. */
  text: string;
  empty: boolean;
  /** agy shows a placeholder for a long paste or scrolls a tall box: the text is not all there. */
  folded: boolean;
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
}
export interface AgyScreen {
  composer?: AgyComposer;
  busy?: AgyBusy;
  queued: string[];
  dialog?: AgyDialog;
  /** The last turn on screen ended with agy's "Interrupted" row. */
  interrupted: boolean;
  /** agy's completion list is open under the box (a "/" command or an "@" file being typed). */
  completion?: boolean;
  /** How many background tasks agy lists under the box as running. */
  tasks?: number;
  /** Files attached to the draft (an image path pasted alone): "▸ 📎 2 media attached" right above the box. */
  attachments?: number;
}

const SPINNER = /^[\u2800-\u28ff]\s{2}(\S.*)$/u;
const QUEUED = /^▸ (.*?)\s*\(alt\+m to send immediately\)$/u;
/** The draft's attachments, and a tip agy shows under the busy row: neither ends the rows above the box. */
const ATTACHED = /^\s*▸ 📎 (\d+) media attached\b/u;
const TIP = /^└ Tip: /u;
const RULE = /^─+$/u;
/** agy's running background tasks, listed under the box above a rule of their own: "  ● [18:07:27] command running",
 * and "  ↓ 1 more" past the fourth. */
const TASK_ROW = /^ {2}[●○] \[\d{1,2}:\d{2}(?::\d{2})?\] \S/u;
const TASK_MORE = /^ {2}↓ \d+ more$/u;
const taskList = (rows: string[]) => rows.length > 0 && rows.every(row => TASK_ROW.test(row) || TASK_MORE.test(row));

/** What agy's screen says it is doing: a dialog waits, the spinner row works, the box alone is idle. */
export function agyScreenStatus(screen: AgyScreen): 'waiting' | 'working' | 'idle' | 'unknown' {
  return screen.dialog ? 'waiting' : screen.busy ? 'working' : screen.composer ? 'idle' : 'unknown';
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

const FOLD = /^↑ \d+ more lines?$/u;
const PASTED = /\[Pasted text #\d+(?: \+\d+ lines?)?\]/u;

/** The grey hint agy shows in an empty box for the permission mode (none in the default mode). */
const MODE_HINT = /^(?:Auto|Plan|Accept-edits) mode: .*\(shift\+tab to cycle\)$/u;
/** The grey note in an empty box after attaching an image agy converted ("GIF converted to PNG (first frame only) — …"). */
const CONVERTED_HINT = /^[A-Za-z0-9]+ converted to [A-Za-z0-9]+ \(.*\) — /u;
function readComposer(rows: string[]): AgyComposer | undefined {
  if (!rows.length || !/^>( |$)/u.test(rows[0])) return undefined;
  if (rows.length === 1 && [MODE_HINT, CONVERTED_HINT].some(hint => hint.test(rows[0].slice(2).trim()))) return { text: '', empty: true, folded: false };
  let folded = false;
  const text = rows.flatMap((row, index) => {
    const body = index === 0 ? row.slice(2) : row.startsWith('  ') ? row.slice(2) : row;
    if (FOLD.test(body.trim())) { folded = true; return []; }
    if (PASTED.test(body)) folded = true;
    return [body];
  }).join('\n');
  return { text, empty: !text.trim() && !folded, folded };
}

export function parseAgyScreen(screen: string): AgyScreen {
  const lines = screenLines(screen);
  const wide = wideRules(lines);
  const result: AgyScreen = { queued: [], interrupted: false };
  // Background tasks still running are listed between the box's bottom rule and one more.
  const listed = wide.length >= 3 && taskList(lines.slice(wide[wide.length - 2] + 1, wide[wide.length - 1]));
  const [top, bottom] = listed ? wide.slice(-3, -1) : wide.slice(-2);
  if (listed) result.tasks = lines.slice(wide[wide.length - 2] + 1, wide[wide.length - 1])
    .reduce((count, row) => count + (TASK_ROW.test(row) ? 1 : Number(/\d+/.exec(row)?.[0] ?? 0)), 0);
  const last = wide[wide.length - 1];
  let above = lines.length;
  // Under the box: the hint row, or agy's completion list ("> /fork  Create a branch…" rows, then
  // "↑/↓ Navigate · enter Select · tab Complete"), which is not a dialog.
  const completion = wide.length >= 2 && lines.slice(bottom + 1).some(line => /↑\/↓ Navigate\b.*\btab Complete\b/u.test(line));
  if (wide.length >= 2 && bottom > top && (lines.length - last <= 3 || completion)) {
    result.composer = readComposer(lines.slice(top + 1, bottom));
    if (result.composer) above = top;
    if (result.composer && completion) result.completion = true;
  }
  if (!result.composer) result.dialog = readDialog(lines);
  // Busy row and queued messages sit right above the box.
  let index = above - 1;
  const queued: string[] = [];
  for (; index >= 0; index--) {
    const attached = ATTACHED.exec(lines[index]);
    if (attached) { result.attachments ??= Number(attached[1]); continue; }
    if (TIP.test(lines[index])) continue;
    const match = QUEUED.exec(lines[index]);
    if (!match) break;
    queued.unshift(match[1]);
  }
  result.queued = queued;
  const spinner = index >= 0 && result.composer ? SPINNER.exec(lines[index]) : null;
  if (spinner) {
    const label = spinner[1].trim();
    const retry = /\(attempt (\d+)\/(\d+)\)/u.exec(label);
    result.busy = { label, ...(retry && { retry: { attempt: +retry[1], max: +retry[2] } }) };
  }
  const history = lines.slice(0, Math.max(0, spinner ? index : above));
  const lastPrompt = history.reduce((found, line, at) => /^> /u.test(line) ? at : found, -1);
  result.interrupted = lastPrompt >= 0 && history.slice(lastPrompt).some(line => /^\s*⎿\s+Interrupted\b/u.test(line));
  return result;
}

const FOOTER = /↑\/↓ Navigate\b/u;
/** The row a dialog asks its question in. */
const QUESTION = /\?$|^Question \d+\/\d+:/u;
const OPTION = /^(>| ) (?:(\d+)\. )?(\S.*)$/u;

function dialogKind(question: string): AgyDialog['kind'] {
  if (/^Run this command\?/u.test(question)) return 'command';
  if (/^Allow creation of this file\?/u.test(question)) return 'create';
  if (/^Accept this file edit\?/u.test(question)) return 'edit';
  if (/^Question \d+\/\d+:/u.test(question)) return 'question';
  if (/^Do you trust the contents of this project\?/u.test(question)) return 'trust';
  return 'other';
}

/** A dialog in place of the box: options with a focus marker above agy's key hint row. */
export function readDialog(lines: string[]): AgyDialog | undefined {
  let footerAt = -1;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 4); i--) if (FOOTER.test(lines[i])) { footerAt = i; break; }
  if (footerAt < 0) return undefined;
  const options: AgyDialogOption[] = [];
  let at = footerAt - 1;
  while (at >= 0 && !lines[at].trim()) at--;
  // A long option wraps onto rows of its own at the left edge ("…sleep" / "1; done'"): such rows count as the rest of
  // the option above them; those with none above are the dialog's (notes). The question ends the options.
  let wrapped: string[] = [];
  for (; at >= 0; at--) {
    const match = OPTION.exec(lines[at]);
    if (!match && /^\S/u.test(lines[at]) && !RULE.test(lines[at]) && !QUESTION.test(lines[at].trim()) && wrapped.length < 20) { wrapped.unshift(lines[at].trim()); continue; }
    if (!match || RULE.test(lines[at].trim())) break;
    options.unshift({ ...(match[2] && { number: +match[2] }), label: [match[3].trim(), ...wrapped].join(' '), focused: match[1] === '>' });
    wrapped = [];
  }
  at += wrapped.length;
  if (!options.length || options.filter(option => option.focused).length !== 1) return undefined;
  // The question: the nearest row above the options that asks one (a few notes may sit between).
  let questionAt = -1;
  for (let i = at; i >= Math.max(0, at - 3); i--) if (QUESTION.test(lines[i].trim())) { questionAt = i; break; }
  if (questionAt < 0) return undefined;
  const question = lines[questionAt].trim();
  let ruleAt = -1;
  for (let i = questionAt - 1; i >= Math.max(0, questionAt - 60); i--) if (RULE.test(lines[i])) { ruleAt = i; break; }
  const start = ruleAt >= 0 ? ruleAt + 1 : Math.max(0, questionAt - 30);
  const title = ruleAt > 0 ? lines[ruleAt - 1].trim() : '';
  return { kind: dialogKind(question), title, content: lines.slice(start, questionAt).filter(line => line.trim()),
    question, notes: lines.slice(questionAt + 1, at + 1).map(line => line.trim()).filter(Boolean), options, footer: lines[footerAt].trim(),
    span: { top: ruleAt > 0 ? ruleAt - 1 : start, footer: footerAt } };
}

// eslint-disable-next-line no-control-regex
const SGR = /\x1b\[[0-9;:]*m/gu;
function stripStyles(line: string): string { return line.replace(SGR, ''); }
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
  const plain = raw.map(line => stripStyles(line).replace(/\s+$/u, ''));
  const parsed = parseAgyScreen(plain.join('\n'));
  // The turn ends above the busy row, queued rows and the box's top rule (or the dialog).
  let end = plain.length;
  const wide = wideRules(plain);
  if (parsed.composer && wide.length >= 2) end = wide[wide.length - 2];
  if (parsed.composer && wide.length >= 3 && taskList(plain.slice(wide[wide.length - 2] + 1, wide[wide.length - 1]))) end = wide[wide.length - 3];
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
  const last = (test: RegExp) => { for (let i = rows.length - 1; i >= 0; i--) if (test.test(rows[i])) return i; return -1; };
  const label = last(/^\s*Your answer:\s*$/u), footer = last(/^\s*enter Submit\b/u);
  if (label < 0 || footer <= label) return;
  return rows.slice(label + 1, footer).map(row => row.trim()).join('\n').trim();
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

export interface AgyMenu { title: string; rows: { label: string; focused: boolean; current: boolean }[] }
/** A list panel in place of the box ("Switch Model": Search, rows, "Keyboard: ↑/↓ Navigate …"). */
export function parseAgyMenu(screen: string, title: string): AgyMenu | undefined {
  const lines = screenLines(screen);
  const top = lines.lastIndexOf(title);
  if (top < 0) return undefined;
  const footer = lines.findIndex((line, index) => index > top && /^Keyboard: .*↑\/↓ Navigate/u.test(line.trim()));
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
  const footer = lines.findIndex((line, index) => index > top && /^Keyboard: .*↑\/↓ Navigate/u.test(line.trim()));
  if (footer < 0) return undefined;
  // A long list shows a window of it and "[8-15 of 15 items]" under it.
  const rows = lines.slice(top + 1, footer).flatMap(line => {
    if (/^\s*\[\d+-\d+ of \d+ items?\]$/u.test(line)) return [];
    const match = /^(>| ) (\S.*)$/u.exec(line);
    return match ? [{ label: match[2].trim(), focused: match[1] === '>', current: match[2].trim() === '(current)' }] : [];
  });
  return rows.length && rows.filter(row => row.focused).length === 1 ? { title: 'Rewind Conversation', rows } : undefined;
}
/** Whether a rewind row is the prompt `text` (its first line; agy may cut a long one with "…"). A /compact row is
 * one of agy's that Lectern does not list (it reads as a command, transcript.ts); `/goal …` and other typed
 * commands are prompts in both lists. */
export function rewindRowIs(label: string, text: string): boolean {
  const first = text.split('\n')[0].trim();
  return label === first || (label.endsWith('…') && first.startsWith(label.slice(0, -1).trimEnd()));
}
export const rewindCommandRow = (label: string) => /^\/compact(?:\s|…|$)/u.test(label);

export interface AgyBtw { question: string; answer: string[]; expanded: boolean; complete: boolean }
/** agy's /btw answer, drawn above the box behind a bar: "┃ /btw question", a blank bar row, the answer
 * (indented two more), then "┃ Tab to expand · Enter/Esc to dismiss" once it is there. */
export function parseAgyBtw(screen: string): AgyBtw | undefined {
  const lines = screenLines(screen);
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (/^ ┃ \/btw\b/u.test(lines[i])) { start = i; break; }
  if (start < 0) return undefined;
  const rows: string[] = [];
  let footer: string | undefined;
  for (const line of lines.slice(start + 1)) {
    if (!/^ ┃/u.test(line)) break;
    const body = line.replace(/^ ┃ ?/u, '');
    if (/^Tab to (?:expand|collapse) · Enter\/Esc to dismiss$/u.test(body.trim())) { footer = body.trim(); break; }
    rows.push(body);
  }
  while (rows.length && !rows[0].trim()) rows.shift();
  const answer = rows.map(row => row.replace(/^ {2}/u, ''));
  while (answer.length && !answer.at(-1)!.trim()) answer.pop();
  return { question: lines[start].replace(/^ ┃ \/btw\s*/u, '').trim(), answer, expanded: !!footer && footer.startsWith('Tab to collapse'), complete: !!footer && answer.length > 0 };
}
