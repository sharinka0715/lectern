export interface RewindMenu {
  stage: 'checkpoint' | 'confirm';
  rows: { label: string; detail?: string }[];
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
  rewind?: RewindMenu;
  /** A native rewind put this prompt back in the input box. */
  restoredDraft?: string;
  draftOccupied?: boolean;
  /** /compact is running: a message can only wait in the queue (no steering, no "send now"). */
  compacting?: boolean;
}

export type TurnAction =
  | { kind: 'openRewind' | 'flushQueue' }
  /** `keepPrompt`: Lectern's own box holds a draft. Claude Code keeps the prompt (marked
   * interrupted) only with text in its box, so the stop types a placeholder there first. */
  | { kind: 'stop'; keepPrompt?: boolean }
  | { kind: 'rewindTo'; uuid: string }
  | { kind: 'queue' | 'steer'; text: string }
  | { kind: 'checkpoint' | 'previous' | 'next' | 'cancelRewind' | 'restore'; signature: string; index?: number }
  | { kind: 'sendRestored'; text: string; original: string }
  /** A slash command Claude Code runs at once even while it replies (`/goal …`): typed into the
   * empty input box and entered, never queued. */
  | { kind: 'command'; text: string };

/** What a turn action reports back. A stop: whether Claude Code put the prompt back into its box
 * (nothing answered yet) rather than keep it in the conversation, marked interrupted. */
export interface TurnActionResult { takenBack?: boolean }
