import { styledRows, type CellStyle, type StyledRow } from '../core/screen-styles';
import { parseCodexStatusLine, type CodexStatusLine } from './status-line';
import { readCodexDialog, readCodexPanel, type CodexDialog, type CodexPanel } from './dialogs';
import { readAsyncSummary, readAsyncView, type CodexAsyncSummary, type CodexAsyncView } from './async-view';
/**
 * Codex CLI's terminal (0.177.3, its default full-screen "owned" transcript), read from one tmux capture: with styles
 * (`capture-pane -e`, as Lectern polls) or plain text. Layout, bottom up: the hint row, the status line (one to three
 * rows), the input box between two full-width rules, then above the box the usage notice (right above it, at the right),
 * the row of background terminals, the pending inputs (steers waiting for a tool, queued follow-ups), the busy row
 * ("• Working (3s • esc to interrupt)") and the conversation. Codex draws the rules only when it does not know the
 * terminal's background and has more than 16 colours (COLORTERM=truecolor or a 256-colour TERM): otherwise the box is a
 * filled band or has blank rows around it.
 * A dialog (approvals, questions, trust, hooks review, Task is still running, …) or a panel (/model, /permissions)
 * replaces box, status line and hint row. See research/tui.md §2–§8, §10, §12 and tests/fixtures/codex/screens/.
 */
export interface CodexComposer {
  /** The draft as shown: the prompt glyph and the two-column indent of further rows removed, rows joined with
   * newlines (Codex wraps long lines onto further rows too: compare with codexBoxHolds). Folded pastes stay as shown. */
  text: string;
  empty: boolean;
  /** The grey text of an empty box ("Ask Codex to do anything", "Answer the questions to continue."). */
  placeholder?: string;
  /** Not all of the draft is there: a paste folded into "[Pasted Content N chars]", or a tall draft scrolled in the
   * box (an ↑ or ↓ at its right edge; the status line is then pushed off the screen). */
  folded: boolean;
  /** "›"; "»" at the Ultra effort; "!" in shell mode (`!` typed first: Enter runs the command here, not the model). */
  prompt: '›' | '»' | '!';
  shell: boolean;
  /** The glyph is dim: Codex takes no input now (a question or an MCP request waits). Needs styles. */
  disabled?: boolean;
  /** Images attached to the draft ("[Image #1]"). */
  images?: number;
  /** A completion list open over the conversation: "/" commands, "@" mentions, "$" skills (Enter then picks, not sends). */
  popup?: 'slash' | 'mention' | 'skill';
  /** The box's boundary rows (rules, or the blank rows of an unruled box): keys that edit the draft are bound to them. */
  span: { top: number; bottom: number };
  /** Whether Codex drew the rules. */
  ruled: boolean;
}
export interface CodexBusy {
  /** The busy row's header: "Working", a reasoning summary's title, "Reconnecting... waiting for network". Undefined
   * when only the hint row tells (Codex hides the busy row while reply text streams). */
  title?: string;
  /** The busy row's timer, in seconds. */
  elapsed?: number;
  /** The row Codex adds under it: "Connection failed: error sending request", "running hook". */
  detail?: string;
  /** 'status': the busy row; 'hint': the hint row's "esc to interrupt" while text streams; 'run-state': only Lectern's
   * status line says a turn runs ("Working", "Waiting", "Thinking": the bottom pane's task is running, chatwidget/
   * statusline_state.rs). Codex shows no busy row after a final answer while the turn goes on (a Persistent turn
   * sampled again, or sleeping in clock.sleep: sandbox-probed, scratch/codex/impl/settings-probe/p4-persistent.mjs). */
  source: 'status' | 'hint' | 'run-state';
  /** Row index of the busy row, when there is one. */
  row?: number;
}
export interface CodexPendingItem {
  /** The text as shown, its rows joined with newlines (a long one wraps onto further rows). */
  text: string;
  /** Codex showed only its first three rows and "…". */
  truncated: boolean;
}
export interface CodexPending {
  /** "Messages to be submitted after next tool call": Enter during a tool call (Esc interrupts and sends them now). */
  steer: CodexPendingItem[];
  /** "Messages to be submitted at end of turn": steers the server would not take mid-turn. */
  endOfTurn: CodexPendingItem[];
  /** "Queued follow-up inputs": Tab while a reply runs; each goes in as a turn of its own after this one. */
  queued: CodexPendingItem[];
  /** From the first section's header row to the last row of the pending area. */
  span: { top: number; bottom: number };
}
export interface CodexHintRow {
  /** The left-hand hints as shown ("← for agents · ? for shortcuts", "tab to queue message · esc to interrupt"). */
  text: string;
  /** "esc to interrupt" (or "esc twice to interrupt" in Vim insert mode): a turn runs. */
  interrupt: boolean;
  /** "tab to queue message": a turn runs and the box holds a draft. */
  queueHint: boolean;
  /** Esc once in an empty idle box ("esc again to edit previous message"), or the transcript browsed after Esc Esc. */
  backtrack?: 'primed' | 'browsing';
  /** Scrolled up in the transcript ("enter/esc latest · ? shortcuts"). */
  scrolled: boolean;
  /** Ctrl+R history search ("reverse-i-search: …"). */
  historySearch: boolean;
  /** The ? shortcut overlay is open above the box ("? / esc close"). */
  shortcuts: boolean;
  /** Right-hand indicators. */
  planMode: boolean;
  shellMode: boolean;
  /** "Pursuing goal (7s)", "Goal paused (/goal resume)", …: the goal indicator as shown. */
  goal?: string;
  /** Codex 0.178+ Persistent mode indicator on the hint row ("∞ Persistent", "∞ Persistent (2s)", "∞ Sleeping"). */
  persistent?: 'idle' | 'working' | 'sleeping';
  /** "⚠ 1 warning · f2 to view". */
  warnings?: number;
  ideContext: boolean;
}
/** Codex's usage notice, right-aligned on the row right above the box (the "composer gap", which also holds
 * "↓ Back to bottom"): a quota window past its warning threshold (75% used; 50% for the 5h window of Plus and Team),
 * shown until it resets, with no setting to turn it off. No conversation: Lectern reads the quota off the status line. */
export interface CodexUsageNotice {
  /** As shown: "⚠ 5h limit: 9% left · resets at 7:37 PM · /status", "⚠ weekly 4% left", … */
  text: string;
  row: number;
}
export interface CodexExit {
  /** The session to resume ("codex resume <id>", or "Session ID: <id>" when nothing was said). */
  sessionId?: string;
  /** The shared background server kept the session ("To reconnect, run:"; Lectern starts Codex with --no-daemon). */
  daemon: boolean;
}
export interface CodexScreen {
  composer?: CodexComposer;
  busy?: CodexBusy;
  pending?: CodexPending;
  /** A dialog in place of the box that asks the user (approval, question, trust, hooks review, …) or a list panel. */
  dialog?: CodexDialog;
  /** Any other view in place of the box with a key hint row (/status, a list Lectern could not read). */
  panel?: CodexPanel;
  /** A full-screen view: the /resume picker, or the Agent Command Center (← in an empty box, /agents). */
  view?: 'resume-picker' | 'agents-center';
  hints?: CodexHintRow;
  statusLine?: CodexStatusLine;
  /** Background terminals still running ("2 background terminals running · /ps to view · /stop to close"). */
  backgroundTerminals?: number;
  /** Questions request_user_input_async asked, waiting above the box (collapsed) or expanded in its place
   * (async-view.ts). */
  asyncSummary?: CodexAsyncSummary;
  asyncView?: CodexAsyncView;
  /** Subagent threads waiting for an approval ("! Approval needed in Robie [explorer]"). */
  approvalsElsewhere?: string[];
  usageNotice?: CodexUsageNotice;
  /** "↓ Back to bottom · esc": the transcript is scrolled away from its end. */
  scrolledUp: boolean;
  /** The last turn on screen ended "■ Conversation interrupted". */
  interrupted: boolean;
  /** The last turn on screen has ended: its "Worked for 3s • 3:20 PM" row (above the answer when the turn's steps
   * are folded, under it otherwise), or it was interrupted. */
  turnEnded: boolean;
  /** Codex quit: its exit summary is on screen. */
  exited?: CodexExit;
  /** The capture had styles (empty box and preview rows are told by them). */
  styled: boolean;
  /** The conversation ends above this row (the busy row, pending inputs, the box or the dialog start here). */
  conversationEnd: number;
}

export interface ScreenRows {
  /** Plain text of each row, trailing blanks removed. */
  lines: string[];
  rows: StyledRow[];
  styled: boolean;
  /** Columns of the pane: the widest row (a full-width rule when there is one). */
  width: number;
}
/** A capture's rows: all of them, the pane's last (the hint row) included even when blank. */
export function screenRows(capture: string): ScreenRows {
  let text = capture.replace(/\r/g, '');
  if (text.endsWith('\n')) text = text.slice(0, -1);
  const rows = styledRows(text);
  const styled = rows.some(row => row.cells.some(cell => Object.keys(cell).length > 0));
  const lines = rows.map(row => row.text.replace(/\s+$/u, ''));
  return { lines, rows, styled, width: Math.max(0, ...lines.map(line => cells(line))) };
}
/** Terminal cells a row takes: East Asian wide and emoji characters count two. */
export function cells(text: string): number {
  let count = 0;
  for (const char of text) count += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u.test(char) ? 2 : 1;
  return count;
}
const cellAt = (row: StyledRow | undefined, index: number): CellStyle => row?.cells[index] ?? {};
/** Every visible character of the row from column `from` is dim (and nothing else marks it). */
function dimFrom(row: StyledRow | undefined, from: number): boolean {
  const chars = [...(row?.text ?? '')];
  let seen = 0;
  for (let i = from; i < chars.length; i++) {
    if (!chars[i].trim()) continue;
    const cell = cellAt(row, i);
    if (!cell.dim || cell.inverse || cell.bold) return false;
    seen++;
  }
  return seen > 0;
}

const RULE = /^─{20,}$/u;
const PROMPT_ROW = /^([›»!])(?: (.*))?$/u;
/** Placeholder Codex draws when viewing a sub-agent thread (direct input is disabled even if its prompt glyph is bold). */
export const SUBAGENT_VIEW_PLACEHOLDER = 'Viewing sub-agent — direct input is disabled';
/** The grey text Codex shows in an empty box (chatwidget.rs, bottom_pane/mod.rs): told by its style when the
 * capture has styles, by this list when not. */
export const PLACEHOLDERS = ['Ask Codex to do anything', 'Ask a follow-up question', 'Answer the questions to continue.',
  'Respond to the tool suggestion to continue.', 'Respond to the MCP server request to continue.',
  'Complete user verification to continue.', 'Shutting down...', SUBAGENT_VIEW_PLACEHOLDER];
const fullRule = (screen: ScreenRows, index: number) => RULE.test(screen.lines[index] ?? '') && cells(screen.lines[index]) >= Math.max(20, screen.width - 1);
/** Under the box: the status line and the hint row (blank when it has nothing), at most four rows. */
const FOOTER_ROWS = 4;
const footerShaped = (lines: string[], from: number) => lines.length - from <= FOOTER_ROWS && lines.slice(from).every(line => !line || /^ {2}\S|^ {3,}\S/u.test(line));

/** The box's boundary rows. Ruled: the last two full-width rules with the box's prompt row under the upper one and at
 * most the footer under the lower one. Unruled (16 colours, or a filled band): a prompt row at the left edge with a
 * blank row over it, further rows two columns in, then a blank row and the footer. */
function boxBounds(screen: ScreenRows): { top: number; bottom: number; ruled: boolean } | undefined {
  const { lines } = screen;
  const rules = lines.flatMap((_, index) => fullRule(screen, index) ? [index] : []);
  for (let at = rules.length - 1; at >= 1; at--) {
    const top = rules[at - 1], bottom = rules[at];
    if (bottom - top < 2 || !footerShaped(lines, bottom + 1)) continue;
    if (PROMPT_ROW.test(lines[top + 1]) && lines.slice(top + 2, bottom).every(line => !line || line.startsWith('  '))) return { top, bottom, ruled: true };
  }
  if (rules.length) return undefined;
  for (let row = lines.length - 2; row >= Math.max(1, lines.length - 2 - FOOTER_ROWS - 12); row--) {
    if (!PROMPT_ROW.test(lines[row]) || lines[row - 1]) continue;
    // Styles tell the box's glyph (bold, or dim when input is off) from a dialog's focused option (reversed) and a
    // prompt in the history (bold and dim).
    const glyph = cellAt(screen.rows[row], 0);
    if (screen.styled && (glyph.inverse || glyph.bold && glyph.dim)) continue;
    let bottom = row + 1;
    while (bottom < lines.length && lines[bottom].startsWith('  ')) bottom++;
    if (bottom >= lines.length || lines[bottom] || !footerShaped(lines, bottom + 1)) continue;
    return { top: row - 1, bottom, ruled: false };
  }
  return undefined;
}

const SCROLL_MARK = /\s{2,}[↑↓]$/u;
const PASTED = /\[Pasted Content \d+ chars?(?: #\d+)?\]/u;
const IMAGE = /\[Image #\d+\]/gu;
function readComposer(screen: ScreenRows, bounds: { top: number; bottom: number; ruled: boolean }): CodexComposer | undefined {
  const { lines, rows } = screen;
  const first = PROMPT_ROW.exec(lines[bounds.top + 1] ?? '');
  if (!first) return undefined;
  const prompt = first[1] as CodexComposer['prompt'];
  let folded = false;
  const body = lines.slice(bounds.top + 1, bounds.bottom).map((line, index) => {
    let text = index === 0 ? first[2] ?? '' : line.slice(2);
    // A tall draft scrolls in the box: a dim ↑ (or ↓) at the right edge of its first (or last) row.
    if (SCROLL_MARK.test(text)) { folded = true; text = text.replace(SCROLL_MARK, ''); }
    return text.replace(/\s+$/u, '');
  });
  const text = body.join('\n');
  if (PASTED.test(text)) folded = true;
  const glyph = cellAt(rows[bounds.top + 1], 0);
  const composer: CodexComposer = { text, empty: !text, folded, prompt, shell: prompt === '!',
    span: { top: bounds.top, bottom: bounds.bottom }, ruled: bounds.ruled };
  if (screen.styled && glyph.dim && !glyph.bold) composer.disabled = true;
  // An empty box shows grey text: every character after the glyph dim (the capture's styles), or with no styles one
  // of the known texts. A draft is never dim.
  if (body.length === 1 && text && !folded && (screen.styled ? dimFrom(rows[bounds.top + 1], 2) : PLACEHOLDERS.includes(text))) {
    composer.empty = true;
    composer.placeholder = text;
    composer.text = '';
    if (text === SUBAGENT_VIEW_PLACEHOLDER) composer.disabled = true;
  }
  const images = composer.text.match(IMAGE)?.length;
  if (images) composer.images = images;
  return composer;
}

/** The busy row (status_indicator_widget.rs): "• <header> (<timer> • esc to interrupt)" (below true colour the bullet
 * blinks "•"/"◦", with reduced motion it may be left out), then maybe
 * " · 1 background terminal running · /ps to view · /stop to close" or " · running hook"; a narrow pane cuts it with "…". */
const BUSY = /^(?:[•◦] )?(\S.*?) \((\d+s|\d+m \d{2}s|\d+h \d{2}m \d{2}s)(?: • [^)]*)?(?:\)(?: · (.*))?|…)$/u;
const BUSY_DETAIL = /^ {2}└ (.*)$/u;
const BACKGROUND = /^ {2}(\d+) background terminals? running\b/u;
const BACKGROUND_TAIL = /\b(\d+) background terminals? running\b/u;
const BACK_TO_BOTTOM = /^\s+↓ Back to bottom · \S+$/u;
const APPROVAL_ELSEWHERE = /^ {2}! Approval needed in (.+)$/u;
const APPROVAL_MORE = /^ {4}(?:\.\.\.|\/subagents to review requests)$/u;
const SECTION = /^• (Messages to be submitted after next tool call|Messages to be submitted at end of turn|Queued follow-up inputs)\b/u;
const ITEM = /^ {2}↳ (.*)$/u, ITEM_MORE = /^ {4}(\S.*)$/u, ITEM_CUT = /^ {4}…$/u, EDIT_HINT = /^ {4}\S+ edit last queued message$/u;
const SECTION_KEYS = { 'Messages to be submitted after next tool call': 'steer', 'Messages to be submitted at end of turn': 'endOfTurn', 'Queued follow-up inputs': 'queued' } as const;

/** The usage notice (chatwidget/usage_notice.rs UsageNoticeState::line): "⚠ {label} limit: {only }{N%|<1%} left", then
 * maybe " · resets at {7:37 PM|19:37}[ on {14 Dec}]" and " · /status" (left out for a provider's own quota): the first of
 * those that fits half the row, else "⚠ {label} {N%|<1%} left". Labels (chatwidget/rate_limits.rs limit_label_for_window):
 * 5h, daily, weekly, monthly, annual, else "usage" / "secondary usage". Codex never wraps or cuts it (it leaves it out when
 * even the short form does not fit), but a capture while the pane narrows may cut its end: its start is enough. */
const USAGE_NOTICE = /^⚠ (?:5h|daily|weekly|monthly|annual|usage|secondary usage) (?:limit(?::|$)|(?:<1%|\d{1,3}%)(?: left\b|$))/u;
/** The row right above the box (transcript_view/composer_gap.rs) holds the notice right-aligned, one column in from the
 * conversation's right edge. */
export const usageNoticeRow = (line: string) => /^ +⚠ /u.test(line) && USAGE_NOTICE.test(line.trimStart());
/** Codex's tip under the busy row once a turn has run 30 s (app/turn_tips.rs, "  └ Tip: …", one row; Lectern starts Codex
 * with tui.show_tooltips=false), not one of the busy row's own rows ("└ Connection failed: …"). */
const TURN_TIP = /^Tip: /u;

interface AboveBox { top: number; busy?: CodexBusy; pending?: CodexPending; backgroundTerminals?: number; approvalsElsewhere?: string[];
  usageNotice?: CodexUsageNotice; scrolledUp: boolean; asyncSummary?: CodexAsyncSummary }
/** A pending section ending at row `end`: its header row and items, or undefined. */
function pendingSection(lines: string[], end: number) {
  let header = end;
  // An answer to an async question shows as "↳ > question", a blank row, "    answer": a blank row inside an item.
  const inside = (row: number) => !lines[row] && ITEM_MORE.test(lines[row + 1] ?? '') && !!lines[row - 1];
  while (header >= 0 && !SECTION.test(lines[header]) && header > end - 60 && (lines[header] || inside(header))) header--;
  const match = SECTION.exec(lines[header] ?? '');
  if (!match) return undefined;
  const items: CodexPendingItem[] = [];
  for (let row = header + 1; row <= end; row++) {
    const item = ITEM.exec(lines[row]);
    if (item) { items.push({ text: item[1], truncated: false }); continue; }
    if (items.length && inside(row)) { items[items.length - 1].text += '\n'; continue; }
    if (EDIT_HINT.test(lines[row]) && row === end) continue;
    if (ITEM_CUT.test(lines[row]) && items.length) { items[items.length - 1].truncated = true; continue; }
    const more = ITEM_MORE.exec(lines[row]);
    if (more && items.length) { items[items.length - 1].text += '\n' + more[1]; continue; }
    // The header wrapped in a narrow pane ("  send immediately)").
    if (!items.length && /^ {2}\S/u.test(lines[row])) continue;
    return undefined;
  }
  return { header, key: SECTION_KEYS[match[1] as keyof typeof SECTION_KEYS], items };
}
/** The rows Codex keeps between the conversation and the box (whose upper boundary is row `boxTop`), bottom up as
 * bottom_pane/mod.rs stacks them: "↓ Back to bottom" (over the conversation), the pending inputs, approvals waiting in
 * subagent threads, the background terminals' row (only while no busy row shows) and the busy row with its detail
 * rows. `top`: the first of them; the conversation ends above it. */
function aboveBox(lines: string[], boxTop: number): AboveBox {
  const result: AboveBox = { top: boxTop, scrolledUp: false };
  let row = boxTop - 1;
  const skip = () => { while (row >= 0 && !lines[row]) row--; };
  // The usage notice on the row right above the box (no "↓ Back to bottom" then: Codex shows it only at the end).
  if (row >= 0 && usageNoticeRow(lines[row])) { result.usageNotice = { text: lines[row].trim(), row }; result.top = row; row--; }
  skip();
  if (BACK_TO_BOTTOM.test(lines[row] ?? '')) { result.scrolledUp = true; result.top = row; row--; skip(); }
  // Async questions waiting, collapsed (async-view.ts), under the pending inputs.
  const summary = readAsyncSummary(lines, row);
  if (summary) { result.asyncSummary = summary; result.top = summary.span.top; row = summary.span.top - 1; skip(); }
  // Sections bottom up: queued follow-ups, then end-of-turn steers, then steers waiting for a tool, blank rows between.
  const pending: CodexPending = { steer: [], endOfTurn: [], queued: [], span: { top: row, bottom: row } };
  for (let section = pendingSection(lines, row); section; section = pendingSection(lines, row)) {
    pending[section.key] = section.items;
    pending.span.top = result.top = section.header;
    row = section.header - 1; skip();
  }
  if (pending.span.top < pending.span.bottom) result.pending = pending;
  const approvals: string[] = [];
  while (row >= 0 && (APPROVAL_ELSEWHERE.test(lines[row]) || APPROVAL_MORE.test(lines[row]))) {
    const name = APPROVAL_ELSEWHERE.exec(lines[row]);
    if (name) approvals.unshift(name[1]);
    result.top = row; row--;
  }
  if (approvals.length) { result.approvalsElsewhere = approvals; skip(); }
  const background = BACKGROUND.exec(lines[row] ?? '');
  if (background) { result.backgroundTerminals = Number(background[1]); result.top = row; row--; skip(); }
  // The busy row, with the rows Codex adds under it ("└ Connection failed: …").
  let detailTop = row;
  while (detailTop >= 0 && BUSY_DETAIL.test(lines[detailTop])) detailTop--;
  const busy = BUSY.exec(lines[detailTop] ?? '');
  if (busy) {
    const detail = lines.slice(detailTop + 1, row + 1).map(line => BUSY_DETAIL.exec(line)![1]).filter(text => !TURN_TIP.test(text)).join('\n');
    const terminals = BACKGROUND_TAIL.exec(busy[3] ?? '');
    result.busy = { title: busy[1], elapsed: seconds(busy[2]), source: 'status', row: detailTop, ...(detail && { detail }) };
    if (terminals && result.backgroundTerminals === undefined) result.backgroundTerminals = Number(terminals[1]);
    result.top = detailTop;
  }
  return result;
}
function seconds(timer: string): number {
  const parts = /^(?:(\d+)h )?(?:(\d+)m )?(\d+)s$/u.exec(timer);
  return parts ? Number(parts[1] ?? 0) * 3600 + Number(parts[2] ?? 0) * 60 + Number(parts[3]) : 0;
}

/** The hint row has nothing (a draft in an idle box), or one of its hints or indicators. */
const HINT_ROW = /\bfor (?:agents|shortcuts)\b|\bto (?:interrupt|queue)\b|^ {2}esc again\b|^ {2}Browsing transcript\b|^ {2}reverse-i-search:|\blatest\b|\? \/ esc close|\bShell mode$|\bPlan mode\b|\bgoal\b|\bGoal\b|(?:^| {2,})(?:∞ )?(?:Persistent(?:\s+\([^)]*\))?|Sleeping(?:\s+\([^)]*\))?)(?=\s*(?:\||·|$))|⚠ \d|\bIDE(?: context)?$|\? shortcuts$/u;
const hintRow = (line: string) => !line.trim() || HINT_ROW.test(line);
const GOAL = /^(?:Pursuing goal|Goal (?:paused|stalled|hit usage limits|unmet|abandoned|achieved))\b.*$/u;
/** The hint row under the status line: hints at the left, mode indicators right-aligned after a wide gap. */
export function readHintRow(line: string): CodexHintRow {
  const parts = line.trim() ? line.replace(/^ {2}/u, '').split(/\s{3,}/u) : [''];
  const right = line.startsWith('   ') ? parts : parts.slice(1);
  const left = line.startsWith('   ') ? '' : parts[0];
  const result: CodexHintRow = { text: left, interrupt: /\bto interrupt\b/u.test(left), queueHint: /\bto queue(?: message)?\b/u.test(left),
    scrolled: /^(?:enter\/esc|esc) latest\b/u.test(left), historySearch: /^reverse-i-search:/u.test(left), shortcuts: /^\? \/ esc close$/u.test(left),
    planMode: false, shellMode: false, ideContext: false };
  if (/^esc again to edit previous message$/u.test(left)) result.backtrack = 'primed';
  else if (/^Browsing transcript\b/u.test(left)) result.backtrack = 'browsing';
  for (const item of right.join('   ').split(/\s{3,}|\s+\|\s+|\s+·\s+(?=⚠)/u).map(part => part.trim()).filter(Boolean)) {
    const warnings = /^⚠ (\d+)\b/u.exec(item);
    if (/^Plan mode\b/u.test(item)) result.planMode = true;
    else if (item === 'Shell mode') result.shellMode = true;
    else if (/^IDE(?: context)?$/u.test(item)) result.ideContext = true;
    else if (warnings) result.warnings = Number(warnings[1]);
    else if (GOAL.test(item)) result.goal = item;
    else if (/^(?:∞ )?Sleeping(?:\s+\([^)]*\))?$/u.test(item)) result.persistent = 'sleeping';
    else if (/^(?:∞ )?Persistent(?:\s+\([^)]*\))?$/u.test(item)) result.persistent = item.includes('(') ? 'working' : 'idle';
  }
  return result;
}

const RESUME = /^\s*codex resume ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/iu;
/** Codex's exit summary (app/exit_summary.rs), printed on the main screen once the TUI has gone: "To continue this
 * session, run:" (or, with the shared background server, "Disconnected. …" / "To reconnect, run:") over
 * "  codex resume <id>"; a session that never had a message prints "Session ID: <id>" only. */
export function readExit(lines: string[]): CodexExit | undefined {
  for (let row = lines.length - 1; row >= 0; row--) {
    const id = /^Session ID: ([0-9a-f-]{36})$/iu.exec(lines[row]);
    if (id) return { sessionId: id[1].toLowerCase(), daemon: false };
    if (!/^To (?:continue this session|reconnect), run:$/u.test(lines[row])) continue;
    const resume = RESUME.exec(lines[row + 1] ?? '');
    return { ...(resume && { sessionId: resume[1].toLowerCase() }), daemon: lines[row].startsWith('To reconnect') };
  }
  return undefined;
}
/** Full-screen views with no box of the main screen: the /resume picker and the Agent Command Center (a column of
 * conversations left of a narrowed main view, split by "│"). */
function fullView(lines: string[]): CodexScreen['view'] {
  if (lines.slice(0, 3).some(line => /^\s?Resume a previous session$/u.test(line))) return 'resume-picker';
  const column = lines[0]?.indexOf('│') ?? -1;
  if (/^\s*Command Center\b/u.test(lines[0] ?? '') && column > 0 && lines.filter(line => line[column] === '│').length >= lines.length / 2) return 'agents-center';
  return undefined;
}
const PROMPT_IN_HISTORY = /^› \S/u;
/** How the last turn above row `end` ended: "■ Conversation interrupted" or a "Worked for" row after its prompt. */
function lastTurnEnd(screen: ScreenRows, end: number): { interrupted: boolean; ended: boolean } {
  let prompt = -1;
  for (let row = end - 1; row >= 0 && prompt < 0; row--) {
    if (!PROMPT_IN_HISTORY.test(screen.lines[row])) continue;
    const glyph = cellAt(screen.rows[row], 0);
    if (!screen.styled || glyph.bold && glyph.dim) prompt = row;
  }
  const rows = screen.lines.slice(Math.max(0, prompt), end);
  const interrupted = rows.some(line => /^■ Conversation interrupted\b/u.test(line));
  return { interrupted, ended: interrupted || rows.some(line => /^(?:▸ | {2})Worked for \S/u.test(line)) };
}

const SLASH_ROW = /^[› ] \/[\w-]+(?:\s{2,}\S.*)?$/u;
/** A completion list over the conversation right above the box (row `top`). */
function popupAbove(screen: ScreenRows, top: number, draft: string): { kind: CodexComposer['popup']; top: number } | undefined {
  const { lines } = screen;
  if (draft.startsWith('/') && SLASH_ROW.test(lines[top - 1] ?? '')) {
    let first = top - 1;
    while (first > 0 && SLASH_ROW.test(lines[first - 1])) first--;
    return { kind: 'slash', top: first };
  }
  // The @ and $ lists end with their key hints ("enter/tab insert · esc close · ↑/↓ select · ←/→ filter").
  for (let row = top - 1; row >= Math.max(0, top - 3); row--) {
    if (!/\binsert · \S+ close\b/u.test(lines[row])) continue;
    let first = row - 1;
    while (first > 0 && (lines[first - 1] || lines[first - 2]) && first > row - 16) first--;
    return { kind: /\bfilter\b/u.test(lines[row]) ? 'mention' : 'skill', top: first };
  }
  return undefined;
}

/** The status line's run states of a running turn (Starting is Codex's MCP start, Ready idle). */
const RUNNING = new Set(['Working', 'Waiting', 'Thinking']);
export function parseCodexScreen(capture: string): CodexScreen {
  const screen = screenRows(capture);
  const { lines } = screen;
  const result: CodexScreen = { scrolledUp: false, interrupted: false, turnEnded: false, styled: screen.styled, conversationEnd: lines.length };
  const view = fullView(lines);
  if (view) { result.view = view; return result; }
  // Without rules a dialog's focused choice ("› 1. Yes, proceed (y)") looks like a box: its key hints tell it.
  let bounds = boxBounds(screen);
  if (bounds && !bounds.ruled && readCodexDialog(screen)) bounds = undefined;
  let end = lines.length;
  if (bounds) {
    const composer = readComposer(screen, bounds);
    if (composer) {
      result.composer = composer;
      // The status line, then the hint row (Codex leaves it out for a moment after a panel closes).
      const footer = lines.slice(bounds.bottom + 1);
      const hinted = footer.length > 0 && hintRow(footer[footer.length - 1]);
      if (hinted) result.hints = readHintRow(footer[footer.length - 1]);
      const status = hinted ? footer.slice(0, -1) : footer;
      if (status.some(line => line.trim())) result.statusLine = parseCodexStatusLine(status);
      const popup = popupAbove(screen, bounds.top, composer.text);
      if (popup) composer.popup = popup.kind;
      const above = aboveBox(lines, popup?.top ?? bounds.top);
      end = above.top;
      result.scrolledUp = above.scrolledUp || !!result.hints?.scrolled;
      if (above.busy) result.busy = above.busy;
      if (above.pending) result.pending = above.pending;
      if (above.backgroundTerminals !== undefined) result.backgroundTerminals = above.backgroundTerminals;
      if (above.approvalsElsewhere) result.approvalsElsewhere = above.approvalsElsewhere;
      if (above.usageNotice) result.usageNotice = above.usageNotice;
      if (above.asyncSummary) result.asyncSummary = above.asyncSummary;
      if (!result.busy && (result.hints?.interrupt || result.hints?.queueHint)) result.busy = { source: 'hint' };
      if (!result.busy && result.statusLine?.runState && RUNNING.has(result.statusLine.runState)) result.busy = { source: 'run-state' };
      if (!result.busy && (result.hints?.persistent === 'working' || result.hints?.persistent === 'sleeping')) result.busy = { source: 'hint' };
    }
  }
  // The async question view in place of the box (its hints are no dialog's): the busy row and pending inputs above it.
  const asyncView = result.composer ? undefined : readAsyncView(screen);
  if (asyncView) {
    result.asyncView = asyncView;
    const above = aboveBox(lines, asyncView.span.top);
    end = above.top;
    if (above.busy) result.busy = above.busy;
    if (above.pending) result.pending = above.pending;
    if (above.backgroundTerminals !== undefined) result.backgroundTerminals = above.backgroundTerminals;
  } else if (!result.composer) {
    const dialog = readCodexDialog(screen);
    if (dialog) { result.dialog = dialog; end = dialog.span.top; }
    else {
      const panel = readCodexPanel(screen);
      if (panel) { result.panel = panel; end = panel.span.top; }
      else {
        const exited = readExit(lines);
        if (exited) result.exited = exited;
      }
    }
  }
  result.conversationEnd = end;
  const last = lastTurnEnd(screen, end);
  result.interrupted = last.interrupted;
  result.turnEnded = last.ended;
  return result;
}

/** The pane title Codex sets (tui.terminal_title, default "activity | thread name | project"): a braille spinner first
 * while a turn runs, "[ ! ] Action Required" / "[ . ] Action Required" (alternating each second) while a dialog waits. */
export interface CodexTitle { spinner: boolean; actionRequired: boolean; text: string }
export function parseCodexTitle(title: string): CodexTitle {
  const action = /^\[ [!.] \] Action Required(?: \| |$)/u.exec(title);
  const spinner = /^(?:● )?[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏](?: \| | |$)/u.exec(title);
  const lead = action?.[0] ?? spinner?.[0] ?? '';
  return { spinner: !!spinner, actionRequired: !!action, text: title.slice(lead.length).trim() };
}

/** Codex draws its box while it still loads (0.177.4: before its folder trust check, and after it until it has the model
 * list, seconds on a slow network): no status line yet, then one with "Approval mode unknown" and no thread id. A message
 * submitted then stays in the box ("Waiting for startup") until Codex is ready, long after Lectern's send gave up on it.
 * `threadKnown`: the conversation's thread is known (a status line not drawn for a moment then is no start). */
export function codexLoading(screen: CodexScreen, threadKnown = false): boolean {
  if (!screen.composer || screen.dialog) return false;
  const line = screen.statusLine;
  if (line?.animating) return false;
  return line ? !line.threadId && (line.approval === 'Approval mode unknown' || line.permissions === 'Permissions unknown') : !threadKnown;
}

/** What the screen says Codex is doing: a dialog that asks (or "Action Required" in the title) waits; the busy row,
 * "esc to interrupt" / "tab to queue message" in the hint row, or the title's spinner works; the box alone is idle.
 * A panel or full-screen view leaves it unknown (nothing can be sent until it closes). The status line Lectern starts
 * Codex with says "Ready" when no task runs (statusline_state.rs, from the state the title's spinner comes from): then a
 * spinner in the title is one Codex has not taken down yet (0.177.4 leaves one up for some 250 ms after a start has
 * loaded, the box idle under it), no work. */
export function codexScreenStatus(screen: CodexScreen, title?: string): 'waiting' | 'working' | 'idle' | 'unknown' {
  const pane = title === undefined ? undefined : parseCodexTitle(title);
  if (screen.dialog?.asks || pane?.actionRequired && !screen.composer) return 'waiting';
  if (screen.busy || pane?.spinner && !(screen.composer && screen.statusLine?.runState === 'Ready')) return 'working';
  return screen.composer ? 'idle' : 'unknown';
}

/** The box's rows, rule to rule: keys that edit the draft are bound to them. */
export function codexComposerSpan(capture: string): { top: number; footer: number } | undefined {
  const box = parseCodexScreen(capture).composer;
  return box && { top: box.span.top, footer: box.span.bottom };
}
/** The row a guarded key's check over rows `span` leaves out on both ends (CodexBackend.keyCommand): the row right above
 * the box, when the span takes it in (the queue's rows down to the box: Alt+↑). Codex's usage notice there changes with
 * the quota, and comes and goes; it says nothing of what the key does. */
export function codexGuardGap(capture: string, span: { top: number; footer: number }): number | undefined {
  const box = parseCodexScreen(capture).composer;
  const gap = box ? box.span.top - 1 : -1;
  return gap >= 0 && gap >= span.top && gap <= span.footer ? gap : undefined;
}
/** The box shows `text` whole: same characters once whitespace is ignored (Codex wraps long lines onto further rows
 * and Lectern cannot tell a wrap from a newline), nothing folded or scrolled away. */
export function codexBoxHolds(composer: CodexComposer | undefined, text: string): boolean {
  if (!composer || composer.folded) return false;
  const flat = (value: string) => value.replace(/\s+/gu, '');
  return flat(composer.text) === flat(text);
}
