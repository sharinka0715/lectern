import { PaneCache } from '../backend/pane-state';

/**
 * A message Lectern sent to agy, until its reply shows. agy draws its busy row some 30–60 ms after Enter takes a
 * message (longer on a loaded machine); a read in between sees the idle box with the prompt gone into the history.
 * Read as idle, the chat lost its stop button and got the idle poll a second later: a reply starting meanwhile showed
 * as idle for that second (CI's agy-commands-e2e once). So a plain message counts as at work until the screen shows
 * the reply (the busy row) or a dialog, a read brings a turn's end, or SEND_START_MS pass without either.
 */
export const SEND_START_MS = 3000;

export class SendStarts {
  private readonly sent = new PaneCache<number>();
  /** Enter took a message in this pane. */
  note(paneId: string, at = Date.now()): void { this.sent.set(paneId, at); }
  /** Whether a message sent in this pane may still be about to start (without settling it). */
  pending(paneId: string, now = Date.now()): boolean {
    const at = this.sent.get(paneId);
    return at !== undefined && now - at <= SEND_START_MS;
  }
  /** As of a read: whether the pane's message is still about to start. `shown`: the screen shows a reply at work or a
   * dialog; `ended`: the read brought a turn's end. Either settles it, as does the time. */
  starting(paneId: string, shown: boolean, ended: boolean, now = Date.now()): boolean {
    if (!this.sent.has(paneId)) return false;
    if (shown || ended || !this.pending(paneId, now)) { this.sent.delete(paneId); return false; }
    return true;
  }
  forget(paneId: string): void { this.sent.delete(paneId); }
}
