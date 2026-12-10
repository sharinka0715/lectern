// What the conversation area shows while a conversation is opened and nothing of it is in yet: its first read under
// way (a spinner, TranscriptLoad.tsx) or failed (the error and 「重试」). Over SSH the first read of a long last turn
// takes seconds (the tail window grows from 128 KiB up to 16 MiB at a time until the turn's prompt is in, one round
// trip each); before this the pane showed the new chat's welcome meanwhile. No percentage: how far back the turn
// starts is not known until it is read (the file's size bounds it, often far off), and each step's output is only
// sent once the target has it all.
import type { SessionSnapshot } from "../shared/types";

/** The spinner shows only after this long: a read that is done sooner shows its messages without a flash. */
export const LOAD_SPINNER_DELAY_MS = 300;

export type TranscriptLoad = { state: "loading" } | { state: "failed"; message: string };

export interface TranscriptLoadInput {
  /** The conversation the pane shows ("" for a new chat or a folder). */
  sessionId: string;
  /** Something of it shows already: its messages, a kept transcript, a message being sent. */
  shown: boolean;
  /** The pane's snapshot of it (none until its first read is in). */
  snapshot?: Pick<SessionSnapshot, "status" | "error">;
  /** Opening it failed in the renderer or the main process (watchSession rejected). */
  openError?: string;
  /** What to say when its machine was disconnected meanwhile (a snapshot offline with no error). */
  disconnected: string;
}

/** Loading or failed while a conversation is selected and nothing of it shows; otherwise nothing (its messages, or a
 * conversation that has none: the welcome). Every state but a read under way ends the spinner. */
export function transcriptLoad({ sessionId, shown, snapshot, openError, disconnected }: TranscriptLoadInput): TranscriptLoad | undefined {
  if (!sessionId || shown) return undefined;
  if (openError) return { state: "failed", message: openError };
  if (!snapshot || snapshot.status === "connecting") return { state: "loading" };
  // A read that failed says why; offline without a reason is a machine disconnected (SessionViews.setSshDisconnected).
  // An error state of the session itself (read fine, Claude Code's own) is no failure to read.
  if (snapshot.error && (snapshot.status === "offline" || snapshot.status === "error")) return { state: "failed", message: snapshot.error };
  if (snapshot.status === "offline") return { state: "failed", message: disconnected };
  return undefined;
}
