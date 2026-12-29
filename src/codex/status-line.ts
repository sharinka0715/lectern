/**
 * Codex CLI's status line (`tui.status_line`), the rows between the input box and the hint row. Lectern starts
 * Codex with its own list of items (in this order: model, reasoning, run-state, context-used, used-tokens,
 * thread-id, five-hour-limit, weekly-limit, approval-mode, permissions, fast-mode) and reads them back here by
 * what each says, not by where it stands: Codex leaves out an item it has no value for yet (used-tokens before
 * the first reply, the limits before the first rate-limit report, both limits without a ChatGPT sign-in that
 * reports them), so the positions shift.
 *
 * Codex 0.177.3 joins the items with " · " and wraps a long line onto at most three rows (at a space, or inside a
 * long word: a thread id breaks at a hyphen), the separator ending one row or starting the next; past three rows
 * it cuts the last one with "…" and the items after are lost (`truncated`). Samples:
 * tests/fixtures/codex/screens/ (chatgpt-*, narrow-*, plain16-busy-*).
 */
export type CodexRunState = 'Starting' | 'Ready' | 'Working' | 'Waiting' | 'Thinking';
export interface CodexLimitWindow {
  /** The window as Codex names it: "5h", "daily", "weekly", "monthly", "annual"; "usage" / "secondary usage" for others. */
  label: string;
  /** "75% left" as shown (rounded); `usedPercent` is 100 minus it. Codex shows no reset time in the status line. */
  leftPercent: number;
  usedPercent: number;
}
export interface CodexStatusLine {
  /** The items as shown, in order. */
  items: string[];
  /** The line was cut with "…": the items after the last one shown are not on screen. */
  truncated: boolean;
  /** The model's display name ("GPT-6.3-Astra"; a custom provider without a catalog shows the slug). */
  model?: string;
  /** The reasoning effort ("default" when none is set, "low" … "xhigh", "max", "ultra", "persistent"). */
  reasoning?: string;
  runState?: CodexRunState;
  /** "Context 7% used" / "Context 93% left" (Codex counts both past a fixed baseline of the window). */
  contextUsedPercent?: number;
  contextLeftPercent?: number;
  /** "5.03K used": every token of the thread so far (input + output, not the context), compact. */
  usedTokens?: { text: string; tokens: number };
  threadId?: string;
  /** The start of a thread id the "…" cut short (lowercase, at least its first group): not an id, only what is left of
   * one. Lectern never binds a thread by it alone (backend.ts identifyThread: it narrows the pane process's own files). */
  threadIdPrefix?: string;
  fiveHour?: CodexLimitWindow;
  weekly?: CodexLimitWindow;
  /** Limit windows of other lengths ("daily 30% left", "usage 80% left"). */
  otherLimits?: CodexLimitWindow[];
  /** "Ask for approval", "Approve for me", or the policy's name: "untrusted", "on-request", "granular", "never". */
  approval?: string;
  /** "Read Only", "Workspace", "Full Access", "Custom permissions"; a named permission profile shows its id (in `unknown`). */
  permissions?: string;
  /** fast-mode: the service tier, "Standard" when none is chosen. */
  serviceTier?: string;
  /** Items none of the above patterns took (a custom effort, profile or tier name). */
  unknown: string[];
  /** Codex's Max / Ultra effort-switch banner ("U   L   T   R   A", "M   A   X") temporarily replacing the status line. */
  animating?: boolean;
}

const RUN_STATES = new Set<string>(['Starting', 'Ready', 'Working', 'Waiting', 'Thinking']);
const EFFORTS = new Set(['default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
const APPROVALS = new Set(['Ask for approval', 'Approve for me', 'untrusted', 'on-request', 'on-failure', 'granular', 'never', 'Approval mode unknown']);
const PERMISSIONS = new Set(['Read Only', 'Workspace', 'Full Access', 'Custom permissions', 'Permissions unknown']);
const TIERS = new Set(['Standard', 'Fast', 'Flex', 'Priority']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
/** A thread id cut short: its first group whole, then any part of the rest. */
const UUID_START = /^[0-9a-f]{8}(?:-[0-9a-f]{1,4}(?:-[0-9a-f]{0,4}(?:-[0-9a-f]{0,4}(?:-[0-9a-f]{0,12})?)?)?|-)?$/iu;
const CONTEXT = /^Context (\d{1,3})% (used|left)$/u;
const TOKENS = /^(\d+(?:\.\d+)?)([KMBT]?) used$/u;
const LIMIT = /^(5h|daily|weekly|monthly|annual|usage|secondary usage) (\d{1,3})% left$/u;
const SCALE: Record<string, number> = { '': 1, K: 1e3, M: 1e6, B: 1e9, T: 1e12 };
const SEPARATOR = ' · ';
/** Codex 0.180+'s animated Max / Ultra splash banner that replaces the status line for ~2.5 s on effort switch. */
const EFFORT_SPLASH = /^(?:U(?:\s+L\s+T\s+R\s+A|LTRA)|M(?:\s+A\s+X|AX))$/u;

/** The status line's rows as one line: a row break at a separator or a space is a space; inside a word (a thread id
 * broken after a hyphen) nothing. */
export function joinStatusRows(rows: string[]): string {
  let line = '';
  for (const raw of rows.map(row => row.trim()).filter(Boolean)) {
    if (!line) { line = raw; continue; }
    const inWord = /-$/u.test(line) && /^[0-9a-f]/iu.test(raw) && !line.endsWith(' ·') && !raw.startsWith('·');
    line += inWord ? raw : ' ' + raw;
  }
  return line;
}

function limitWindow(match: RegExpExecArray): CodexLimitWindow {
  const left = Number(match[2]);
  return { label: match[1], leftPercent: left, usedPercent: 100 - left };
}

/** The status line from its rows (or the joined line). */
export function parseCodexStatusLine(rows: string[] | string): CodexStatusLine {
  let line = typeof rows === 'string' ? rows.trim() : joinStatusRows(rows);
  const truncated = /…$/u.test(line);
  // "Workspace ·…" and "<id> …" end on a whole item; "5h 75…" cuts the last one short.
  const cut = truncated && !/[\s·]…$/u.test(line);
  if (truncated) line = line.replace(/\s*·?\s*…$/u, '');
  const items = line.split(SEPARATOR).map(item => item.replace(/^·\s*|\s*·$/gu, '').trim()).filter(Boolean);
  if (!truncated && items.length === 1 && EFFORT_SPLASH.test(items[0])) return { items, truncated: false, unknown: [], animating: true };
  const result: CodexStatusLine = { items, truncated, unknown: [] };
  for (const [index, item] of items.entries()) {
    // A cut last item is not read for its value (its number may be cut short).
    if (cut && index === items.length - 1) {
      if (UUID_START.test(item)) result.threadIdPrefix = item.toLowerCase();
      result.unknown.push(item);
      continue;
    }
    let match: RegExpExecArray | null;
    if (UUID.test(item)) result.threadId ??= item.toLowerCase();
    else if ((match = CONTEXT.exec(item))) {
      if (match[2] === 'used') result.contextUsedPercent = Number(match[1]); else result.contextLeftPercent = Number(match[1]);
    } else if ((match = TOKENS.exec(item))) result.usedTokens = { text: item, tokens: Math.round(Number(match[1]) * SCALE[match[2]]) };
    else if ((match = LIMIT.exec(item))) {
      const window = limitWindow(match);
      if (window.label === '5h') result.fiveHour = window;
      else if (window.label === 'weekly') result.weekly = window;
      else (result.otherLimits ??= []).push(window);
    } else if (RUN_STATES.has(item) && !result.runState) result.runState = item as CodexRunState;
    else if (APPROVALS.has(item) && !result.approval) result.approval = item;
    else if (PERMISSIONS.has(item) && !result.permissions) result.permissions = item;
    else if (TIERS.has(item) && !result.serviceTier) result.serviceTier = item;
    else if (EFFORTS.has(item) && !result.reasoning) result.reasoning = item;
    else if (!result.model && !/% (?:used|left)$/u.test(item)) result.model = item;
    else result.unknown.push(item);
  }
  return result;
}
