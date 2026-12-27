export interface RewindMenu {
  stage: 'checkpoint' | 'confirm';
  /** A checkpoint's `detail`: its code changes ("a.txt +1", "No code changes"). A summary choice's
   * `input`, while focused: the context typed so far ('' none yet). */
  rows: { label: string; detail?: string; input?: string }[];
  /** The confirmation: what the focused choice does ("The code will be restored -1 in a.txt."), and
   * warnings ("Restored files go back whole, …"). */
  notes?: string[];
  warnings?: string[];
  focused: number;
  /** Native overflow counters, in choices (including the final current row). */
  before?: number;
  after?: number;
  /** Present on the native restore confirmation. */
  message?: string;
  /** Fingerprint of the live choices and cursor, independent of relative timestamps. */
  signature: string;
}

export interface TurnControls {
  running: boolean;
  canStop: boolean;
  queued: string[];
  /** Antigravity CLI: "send now" went (alt+m); the queue goes in when the current step ends. */
  queueSending?: boolean;
  rewind?: RewindMenu;
  /** A native rewind put this prompt back in the input box. */
  restoredDraft?: string;
  draftOccupied?: boolean;
  /** /compact is running: a message can only wait in the queue (no steering, no "send now"). */
  compacting?: boolean;
  /** Codex 0.178+ Persistent turn: Codex steers every message into the running turn (no end-of-turn queue). */
  steerOnly?: boolean;
  /** Codex CLI: Persistent turn currently paused in a timed wait (∞ Sleeping / clock.sleep). */
  sleeping?: boolean;
}

export type TurnAction =
  | { kind: 'openRewind' | 'flushQueue' }
  /** Take the queued messages back (the native Up in an empty box) while the reply runs on: their text goes to Lectern's box. */
  | { kind: 'withdrawQueue' }
  /** `keepPrompt`: Lectern's own box holds a draft. Claude Code keeps the prompt (marked
   * interrupted) only with text in its box, so the stop types a placeholder there first. */
  | { kind: 'stop'; keepPrompt?: boolean }
  | { kind: 'rewindTo'; uuid: string }
  | { kind: 'queue' | 'steer'; text: string }
  | { kind: 'checkpoint' | 'previous' | 'next' | 'cancelRewind'; signature: string; index?: number }
  /** A choice on the rewind confirmation (default: Restore conversation); a summary's optional context. */
  | { kind: 'restore'; signature: string; choice?: RewindChoice; context?: string }
  | { kind: 'sendRestored'; text: string; original: string }
  /** A slash command Claude Code runs at once even while it replies (`/goal …`): typed into the
   * empty input box and entered, never queued. */
  | { kind: 'command'; text: string }
  /** Claude Code's /btw (btw.ts): ask a side question; show or close Lectern's panel (closing
   * Claude Code's while it still answers drops that answer); fork the newest answer into a
   * background agent, or clear the earlier side questions, in Claude Code's own panel. */
  | { kind: 'btw'; question: string }
  | { kind: 'btwOpen' | 'btwClose' | 'btwFork' | 'btwClear' }
  /** Codex CLI's Plan mode on or off (Shift+Tab in its idle box, codex/plan-mode.ts). */
  | { kind: 'planMode'; on: boolean };

/** What a turn action reports back. A stop: whether Claude Code put the prompt back into its box
 * (nothing answered yet) rather than keep it in the conversation, marked interrupted. */
/** `withdrawn`: the queued messages taken back (withdrawQueue), in queue order, one per line; `alreadySent`: the reply
 * ended as they were being taken back and the CLI had sent them already (nothing taken back, nothing left in its box). */
export interface TurnActionResult { takenBack?: boolean; withdrawn?: string; alreadySent?: boolean }

/** The rewind confirmation's choices in Claude Code's order (2.1.300–2.1.332). The code ones show only
 * when Write/Edit changed files since the prompt; a summary takes optional context. */
export const REWIND_CHOICES = ['Restore code and conversation', 'Restore conversation', 'Restore code', 'Summarize from here', 'Summarize up to here', 'Never mind'] as const;
export type RewindChoice = typeof REWIND_CHOICES[number];
/** The choices a confirmation page offers, in order: all six, or without the two code ones. */
export function rewindChoices(menu: Pick<RewindMenu, 'rows'>): RewindChoice[] {
  const code = menu.rows.some(row => /^Restore (?:code|conversation and code)/u.test(row.label));
  return REWIND_CHOICES.filter(choice => code || !/code/u.test(choice));
}
/** A row's choice ("Restore conversation and code" is an older name of the first). */
export const rowChoice = (label: string) => label === 'Restore conversation and code' ? 'Restore code and conversation' : label;
