import type { ScreenRows } from './screen';
import { dialogFooter, type CodexHint } from './hints';
import type { NativePermissionScreen } from '../shared/native-permission';
import { t } from '../shared/i18n';
/**
 * Codex CLI's dialogs (0.177.3), drawn in place of the input box, its status line and hint row: tool approvals
 * (bottom_pane/approval_overlay.rs), request_user_input questions (bottom_pane/request_user_input/), MCP elicitations,
 * folder trust, the startup hooks review, the model migration notice, "Task is still running", "Implement this
 * plan?", and the list panels (/model, /permissions, /subagents). All end with a key hint row; their choices are
 * "› 1. Label (key)" rows (the focused one reversed and marked ›), a description two columns after the label.
 * Choices come from the server's decisions, so they are told by their words, never by their number.
 */
export type CodexDialogKind = 'exec' | 'patch' | 'network' | 'permissions' | 'mcp' | 'question' | 'unanswered' | 'trust'
  | 'hooks' | 'model-migration' | 'task-running' | 'plan' | 'worktree' | 'cwd' | 'update' | 'list' | 'other';
export interface CodexDialogOption {
  number?: number;
  /** As shown, its key included ("Yes, proceed (y)"); a wrapped label joined with spaces. */
  label: string;
  description?: string;
  /** The key Codex names for it: "y", "p", "a", "d", "esc". */
  key?: string;
  focused: boolean;
  /** Marked "(current)". */
  current?: boolean;
}
export interface CodexQuestion {
  index: number;
  total: number;
  /** "(2 unanswered)"; undefined when all are answered. */
  unanswered?: number;
  /** The question's text (blue in Codex), its rows joined with spaces. */
  text: string;
}
export interface CodexDialog {
  kind: CodexDialogKind;
  /** Codex waits for the user (an approval, a question, a notice): Lectern shows a card. Lists the user opened do not. */
  asks: boolean;
  title: string;
  /** Rows between the title and the choices ("Environment: local", "Reason: …", "$ touch …", the trust text). */
  content: string[];
  options: CodexDialogOption[];
  question?: CodexQuestion;
  /** A text field under the choices (a question's notes, a free-text answer): what is typed, or its grey placeholder. */
  input?: { text: string; placeholder: boolean };
  /** A long list scrolls: "↑" over it, "↓" under it. */
  more?: { above: boolean; below: boolean };
  footer: string;
  hints: CodexHint[];
  /** Its rows on the screen read, title to key hints: keys sent to it are bound to these (the guard's dialog rows). */
  span: { top: number; footer: number };
}
/** A view in place of the box with key hints but no choices Lectern reads (/status, a picker). */
export interface CodexPanel { title: string; rows: string[]; footer: string; hints: CodexHint[]; span: { top: number; footer: number } }

const TITLES: [CodexDialogKind, RegExp][] = [
  // A narrow pane wraps the longer titles: their first row is enough.
  ['exec', /^Would you like to (?:run the following\b|send input to terminal\b)/u],
  ['patch', /^Would you like to make the following\b/u],
  ['network', /^Do you want to approve network access\b/u],
  ['permissions', /^Would you like to grant these\b/u],
  ['mcp', /^(?:Field \d+\/\d+\b.*|Codex cannot display this form from .+)$/u],
  ['question', /^Question \d+\/\d+\b.*$/u],
  ['unanswered', /^Submit with unanswered questions\?$/u],
  ['trust', /^Folder access$/u],
  ['hooks', /^Hooks need review$/u],
  ['task-running', /^Task is still running$/u],
  ['plan', /^Implement this plan\?$/u],
  ['worktree', /^Where should the new conversation run\?$/u],
  // Resuming or forking a thread recorded in another folder (cwd_prompt.rs): which folder it runs in.
  ['cwd', /^Working directory · \S+$/u],
  // The startup update offer (update_prompt.rs): not the conversation's, Lectern skips it itself (CodexBackend).
  ['update', /^Update available\b/u],
];
const ASKS = new Set<CodexDialogKind>(['exec', 'patch', 'network', 'permissions', 'mcp', 'question', 'unanswered', 'trust', 'hooks', 'model-migration', 'task-running', 'plan', 'cwd', 'other']);
/** How far above the choices a dialog's title may be (an approval's command, a long wrapped question, the trust text). */
const TITLE_ROWS = 60;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uffef]/u;
/** Joins terminal-wrapped rows of one question: preserves spaces across ASCII word wraps, omits them across CJK wraps. */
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
const OPTION = /^( *)(?:(›) +| +)?(\d+)\. (\S.*)$/u;
const UNNUMBERED = /^(›)?( +)(\S.*)$/u;
const SCROLL = /^\s*([↑↓])$/u;
const INNER_RULE = /^ {1,4}─{10,}$/u;
/** The key a choice names last: "(y)", "(p)", "(a)", "(d)", "(esc)" (not "(Recommended)", "(current)"). */
const KEY = /\(([a-z]|esc|tab|enter)\)$/u;

const isBlank = (line: string | undefined) => !line?.trim();
const firstVisible = (line: string) => line.search(/\S/u);
/** Label and description: two columns or more apart (the description dim, or reversed with the focus). */
function splitColumns(text: string, column: number): { label: string; description?: string; descriptionColumn?: number } {
  const gap = /\S( {2,})(\S)/u.exec(text);
  if (!gap) return { label: text.trim() };
  const at = gap.index + 1 + gap[1].length;
  return { label: text.slice(0, gap.index + 1).trim(), description: text.slice(at).trim(), descriptionColumn: column + at };
}

interface OptionBlock { top: number; bottom: number; options: CodexDialogOption[]; more?: { above: boolean; below: boolean } }
/** The choices ending at row `end` (bottom up to the first blank row): numbered rows, rows wrapped from them, and in a
 * scrolled list (↑/↓ rows) the unnumbered rows past the ninth. */
function optionBlock(screen: ScreenRows, end: number): OptionBlock | undefined {
  const { lines, rows } = screen;
  let top = end;
  while (top > 0 && !isBlank(lines[top - 1])) top--;
  const scrolled = lines.slice(top, end + 1).some(line => SCROLL.test(line));
  // Rows right over the first choice belong to the dialog's text (an MCP form's field label and description).
  while (top < end && !OPTION.test(lines[top]) && !SCROLL.test(lines[top]) && !(scrolled && /^›/u.test(lines[top]))) top++;
  const options: (CodexDialogOption & { column: number; descriptionColumn?: number })[] = [];
  const more = { above: false, below: false };
  for (let row = top; row <= end; row++) {
    const line = lines[row];
    const arrow = SCROLL.exec(line);
    if (arrow) { if (arrow[1] === '↑') more.above = true; else more.below = true; continue; }
    const numbered = OPTION.exec(line);
    const last = options[options.length - 1];
    const indent = firstVisible(line);
    // Past the ninth choice a scrolled list numbers no more: such rows start at about the labels' column.
    const unnumbered = !numbered && scrolled && last ? UNNUMBERED.exec(line) : null;
    const listed = !!unnumbered && (!!unnumbered[1] || Math.abs(line.length - unnumbered[3].length - last!.column) <= 1);
    // A row wrapped from the choice above: under its description, or under its label.
    if (!numbered && !listed && last) {
      const text = line.trim();
      if (last.descriptionColumn !== undefined && indent >= last.descriptionColumn - 1) last.description = `${last.description} ${text}`;
      else last.label = `${last.label} ${text}`;
      continue;
    }
    if (!numbered && !listed) return undefined;
    const marker = numbered ? numbered[2] : unnumbered![1];
    const column = numbered ? line.length - numbered[4].length : line.length - unnumbered![3].length;
    const columns = splitColumns(numbered ? numbered[4] : unnumbered![3], column);
    const cell = rows[row]?.cells[Math.max(0, indent)] ?? {};
    options.push({ ...(numbered && { number: Number(numbered[3]) }), label: columns.label, focused: !!marker || !!cell.inverse, column,
      ...(columns.description !== undefined && { description: columns.description, descriptionColumn: columns.descriptionColumn }) });
  }
  if (!options.length || options.filter(option => option.focused).length > 1) return undefined;
  return { top, bottom: end, ...(more.above || more.below ? { more } : {}), options: options.map(({ column, descriptionColumn, ...option }) => {
    const key = KEY.exec(option.label)?.[1];
    return { ...option, ...(key && { key: key.toLowerCase() }), ...(/\(current\)/u.test(option.label) && { current: true }) };
  }) };
}

/** The last row with text, if it is a dialog's key hint row (Enter or Esc among its hints). */
function footerRow(lines: string[]): { at: number; hints: CodexHint[] } | undefined {
  let at = lines.length - 1;
  while (at >= 0 && isBlank(lines[at])) at--;
  const hints = at >= 0 ? dialogFooter(lines[at]) : undefined;
  // The main screen's own hint rows are no dialog's ("esc again to edit previous message", "esc to interrupt",
  // "enter/esc latest · ? shortcuts"): a dialog's offers Enter for something, or Esc to leave.
  const enter = hints?.some(hint => hint.key.split('/').includes('enter') && hint.action !== 'latest');
  const leave = hints?.some(hint => hint.key.split('/').includes('esc') && /^(?:back|close|cancel|skip|exit|confirm|go back)\b/u.test(hint.action));
  return hints && (enter || leave) ? { at, hints } : undefined;
}
/** A text field between two short rules under the choices: "› my note here", or its grey placeholder ("› Add notes"). */
function inputField(screen: ScreenRows, end: number): { top: number; text: string; placeholder: boolean } | undefined {
  const { lines, rows } = screen;
  if (!INNER_RULE.test(lines[end] ?? '')) return unruledField(screen, end);
  let top = end - 1;
  while (top >= 0 && !INNER_RULE.test(lines[top]) && end - top < 12) top--;
  if (top < 0 || !INNER_RULE.test(lines[top])) return undefined;
  const body = lines.slice(top + 1, end).map(line => line.trim().replace(/^› ?/u, ''));
  const first = rows[top + 1];
  const start = (first?.text ?? '').search(/›/u) + 2;
  // Grey: every character dim; with no styles one of Codex's two field placeholders.
  const grey = body.length === 1 && !!first && (screen.styled ? [...first.text].slice(start).every((char, i) => !char.trim() || first.cells[start + i]?.dim)
    : ['Add notes', 'Select an option to add notes', ...FIELD_PLACEHOLDERS].includes(body[0]));
  return { top, text: grey ? '' : body.join('\n'), placeholder: grey };
}
/** The notes field when Codex draws no rules (16 colours, or the terminal's background known): "› text" between blank
 * rows right under the choices, wrapped rows under its first. */
function unruledField(screen: ScreenRows, end: number): { top: number; text: string; placeholder: boolean } | undefined {
  const { lines } = screen;
  let top = end;
  while (top > 0 && top > end - 12 && !/^ {2}›(?: |$)/u.test(lines[top]) && !isBlank(lines[top - 1])) top--;
  if (!/^ {2}›(?: |$)/u.test(lines[top] ?? '') || OPTION.test(lines[top]) || !isBlank(lines[top - 1])) return undefined;
  let above = top - 1;
  while (above > 0 && isBlank(lines[above])) above--;
  if (!lines.slice(Math.max(0, above - 12), above + 1).some(line => OPTION.test(line))) return undefined;
  const field = textField(screen, end);
  return field && { ...field, placeholder: field.placeholder || ['Add notes', 'Select an option to add notes'].includes(field.text), text: ['Add notes', 'Select an option to add notes'].includes(field.text) ? '' : field.text };
}
/** An MCP form's text field (mcp_server_elicitation.rs): "› Type your answer" (its grey placeholder) or what is typed,
 * right over the key hints, wrapped rows under its first. */
const FIELD_PLACEHOLDERS = ['Type your answer', 'Type your answer (optional)', 'Enter a whole number', 'Enter a whole number (optional)', 'Enter a number', 'Enter a number (optional)'];
function textField(screen: ScreenRows, end: number): { top: number; text: string; placeholder: boolean } | undefined {
  const { lines, rows } = screen;
  let top = end;
  while (top > 0 && top > end - 12 && !/^ {2}›(?: |$)/u.test(lines[top]) && !isBlank(lines[top - 1])) top--;
  const first = /^ {2}›(?: (.*))?$/u.exec(lines[top] ?? '');
  if (!first) return undefined;
  const body = [first[1] ?? '', ...lines.slice(top + 1, end + 1).map(line => line.trim())].join(' ').trim();
  const start = 4, row = rows[top];
  const grey = top === end && !!row && (screen.styled ? [...row.text].slice(start).every((char, i) => !char.trim() || row.cells[start + i]?.dim)
    : FIELD_PLACEHOLDERS.includes(body));
  return { top, text: grey ? '' : body, placeholder: grey };
}
function titleKind(title: string): CodexDialogKind | undefined {
  return TITLES.find(([, pattern]) => pattern.test(title))?.[0];
}

/** The dialog in place of the box (parseCodexScreen reads it only when there is no box). */
export function readCodexDialog(screen: ScreenRows): CodexDialog | undefined {
  const { lines } = screen;
  const footer = footerRow(lines);
  if (!footer) return undefined;
  let end = footer.at - 1;
  while (end >= 0 && isBlank(lines[end])) end--;
  const input = inputField(screen, end);
  if (input) { end = input.top - 1; while (end >= 0 && isBlank(lines[end])) end--; }
  const choices = optionBlock(screen, end);
  // No choices: an MCP form's text field (between rules like the notes, or bare without them).
  const field = choices ? undefined : input ?? textField(screen, end);
  const block = choices ?? (field && { top: field.top, bottom: field.top, options: [] });
  if (!block) return undefined;
  let titleAt = -1, kind: CodexDialogKind | undefined;
  for (let row = block.top - 1; row >= Math.max(0, block.top - TITLE_ROWS) && titleAt < 0; row--) {
    kind = titleKind(lines[row].trim());
    if (kind) titleAt = row;
  }
  // A text field with no choices is only an MCP form's (its string or number field).
  if (field && kind !== 'mcp') return undefined;
  if (titleAt < 0) {
    // A list (or a notice): its title is the nearest group of rows above the choices, the model migration notice's
    // ("Meet GPT-6 Sol") the one above its text.
    // An unknown dialog that asks to confirm or cancel ("Press enter to confirm or esc to cancel") still asks.
    const confirm = footer.hints.some(hint => hint.action === 'confirm') && footer.hints.some(hint => hint.action === 'cancel');
    kind = block.options.some(option => /^Try new model\b/u.test(option.label)) ? 'model-migration' : confirm ? 'other' : 'list';
    let row = block.top - 1;
    while (row >= 0 && isBlank(lines[row])) row--;
    while (row > 0 && !isBlank(lines[row - 1])) row--;
    if (kind === 'model-migration') for (let up = row - 1; up >= Math.max(0, row - 4); up--) if (/^\s*Meet \S/u.test(lines[up])) { row = up; break; }
    if (row < 0 || !/^ {1,4}\S/u.test(lines[row])) return undefined;
    titleAt = row;
  }
  const title = lines[titleAt].trim();
  const content = lines.slice(titleAt + 1, block.top).map(line => line.trim()).filter(Boolean);
  const dialog: CodexDialog = { kind: kind!, asks: ASKS.has(kind!), title, content, options: block.options,
    footer: lines[footer.at].trim(), hints: footer.hints, span: { top: titleAt, footer: footer.at } };
  if (block.more) dialog.more = block.more;
  if (input) dialog.input = { text: input.text, placeholder: input.placeholder };
  else if (field) dialog.input = { text: field.text, placeholder: field.placeholder };
  const question = /^Question (\d+)\/(\d+)(?: \((\d+) unanswered\))?/u.exec(title);
  if (question) dialog.question = { index: Number(question[1]), total: Number(question[2]),
    ...(question[3] && { unanswered: Number(question[3]) }), text: joinWrapped(content) };
  return dialog;
}

/** Any other view in place of the box that ends with key hints to leave it (/status: "←/→ tabs · … · esc close"): its
 * title is the nearest bold row (or ">_ " header) over it. Read when neither box nor dialog is there. */
export function readCodexPanel(screen: ScreenRows): CodexPanel | undefined {
  const { lines, rows } = screen;
  const footer = footerRow(lines);
  if (!footer || !footer.hints.some(hint => hint.key === 'esc')) return undefined;
  const header = lines.slice(Math.max(0, footer.at - 30), footer.at).findIndex(line => /^\s*>_ /u.test(line));
  for (let row = header >= 0 ? Math.max(0, footer.at - 30) + header : footer.at - 1; row >= Math.max(0, footer.at - 30); row--) {
    const at = firstVisible(lines[row]);
    if (at < 0 || at > 4) continue;
    if (!/^\s*>_ /u.test(lines[row]) && !(screen.styled && rows[row]?.cells[at]?.bold && isBlank(lines[row - 1]))) continue;
    return { title: lines[row].trim().replace(/\s{2,}.*$/u, ''), rows: lines.slice(row + 1, footer.at).map(line => line.trim()).filter(Boolean),
      footer: lines[footer.at].trim(), hints: footer.hints, span: { top: row, footer: footer.at } };
  }
  return undefined;
}

const TOOL_KINDS = new Set<CodexDialogKind>(['exec', 'patch', 'network', 'permissions']);
/** The choice that refuses and lets the user say what to do instead (exec, patch, network approvals): Codex cancels the
 * call and ends the turn, its box then takes the guidance as the next message. */
export const TELL_CODEX = 'No, and tell Codex what to do differently';
/** Folder trust's accepting choice ("› 1. Trust and continue"); the other, "Back to Agent Command Center", and Esc decline. */
export const CODEX_TRUST_CHOICE = 'Trust and continue';
/** An MCP server's tool approval (mcp_server_elicitation.rs: a one-field form "Allow the … MCP server to run tool …?",
 * Allow / Allow for this session / Always allow / Cancel or Deny). */
export const isMcpApproval = (dialog: CodexDialog) => dialog.kind === 'mcp' && /^Field 1\/1\b/u.test(dialog.title)
  && dialog.options.some(option => option.label === 'Allow') && dialog.options.some(option => option.label === 'Cancel' || option.label === 'Deny');
/** Which card answers a dialog: a permission card (approvals, an MCP tool's approval, the trust, hooks, plan and other
 * notices that ask), the question card (request_user_input and its unanswered confirmation, MCP forms), or none (lists the
 * user opened, the update offer Lectern skips itself). */
export function codexDialogCard(dialog: CodexDialog): 'permission' | 'question' | undefined {
  if (!dialog.asks) return undefined;
  if (dialog.kind === 'question' || dialog.kind === 'unanswered') return 'question';
  if (dialog.kind === 'mcp' && /^Field \d+\/\d+\b/u.test(dialog.title) && !isMcpApproval(dialog)) return 'question';
  return 'permission';
}
/** Whether an approval dialog belongs to a subagent thread ("Thread: /root/…" or "o to open thread"). */
export const isSubagentApproval = (dialog: Pick<CodexDialog, 'content' | 'hints'>) =>
  dialog.content.some(line => /^Thread:\s+\S/u.test(line)) || dialog.hints.some(hint => hint.key === 'o' && /^open\b/u.test(hint.action));
/** Footer marker for the synthetic card that opens Codex's `/subagents` approval dialog when `! Approval needed in …` persists. */
export const SUBAGENT_REVIEW_FOOTER = '/subagents to review requests';
export const isSubagentReviewScreen = (card: Pick<NativePermissionScreen, 'kind' | 'footer'>) =>
  card.kind === 'native-dialog' && card.footer === SUBAGENT_REVIEW_FOOTER;
/** Synthetic in-chat card surfaced when `! Approval needed in <agent>` stays on screen without auto-promoting the dialog. */
export function codexSubagentReviewScreen(agents: readonly string[]): NativePermissionScreen {
  return {
    kind: 'native-dialog',
    title: t('codexDialogs.subagentApprovalTitle'),
    subtitle: [t('codexDialogs.subagentApprovalBody'), ...agents.map(name => `• ${name}`)],
    content: [],
    question: '',
    options: [{ number: 1, label: t('codexDialogs.subagentApprovalReview'), focused: true }],
    footer: SUBAGENT_REVIEW_FOOTER,
  };
}
/** A Codex dialog as Lectern's permission card shows it: tool approvals (an MCP tool's included) as permission dialogs,
 * the rest by the common layout ('native-dialog'). Choices keep Codex's numbers; a choice Codex lists without one gets
 * its place in the list. "No, and tell Codex what to do differently" takes the user's words (written, then sent as the
 * next message once Codex has ended the turn). Esc there cancels the call and ends the turn, as that choice does. */
export function codexPermissionScreen(dialog: CodexDialog): NativePermissionScreen {
  const mcp = isMcpApproval(dialog), tool = TOOL_KINDS.has(dialog.kind) || mcp;
  // The approval's question is its field's first row; what the tool gets follows ("text: hi").
  const title = mcp ? dialog.content[0] ?? dialog.title : dialog.title, content = mcp ? dialog.content.slice(1) : dialog.content;
  const esc = dialog.hints.find(hint => hint.key.split('/').includes('esc'));
  const interrupts = dialog.kind === 'exec' || dialog.kind === 'patch' || dialog.kind === 'network';
  const escNotice = isSubagentApproval(dialog) ? t('codexDialogs.escEndsSubagentTurn') : t('codexDialogs.escEndsTurn');
  return { ...(!tool && { kind: 'native-dialog' as const }), title, subtitle: [], content,
    question: dialog.question?.text ?? title,
    options: dialog.options.map((option, index) => ({ number: option.number ?? index + 1, label: option.label, focused: option.focused,
      ...(option.label.startsWith(TELL_CODEX) && { writeIn: true }) })),
    footer: dialog.footer, ...(esc && { escape: esc.action }), ...(interrupts && { notice: [escNotice] }) };
}
/** Whether a dialog on screen is still the one a card was made from: same kind, title and choices (by their words). */
export function sameCodexDialog(dialog: CodexDialog, other: Pick<CodexDialog, 'kind' | 'title' | 'options'>): boolean {
  return dialog.kind === other.kind && dialog.title === other.title && dialog.options.length === other.options.length
    && dialog.options.every((option, index) => option.label === other.options[index].label);
}
/** The choice whose label starts with `words` ("Yes, proceed", "No, and tell Codex"), never by its number. */
export function codexOption(dialog: CodexDialog, words: string): CodexDialogOption | undefined {
  return dialog.options.find(option => option.label.startsWith(words));
}
