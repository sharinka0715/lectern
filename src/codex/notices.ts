import { PaneCache } from '../backend/pane-state';
import { diagnostic } from '../diagnostics';
import { parseCodexScreen } from './screen';
import { offersKey } from './hints';
import { CodexKeyNotSent, type CodexDialogDriver } from './dialog-keys';

/**
 * Codex CLI's views that are no question of the conversation, closed the way Antigravity CLI's feedback survey is
 * (agy/backend.ts dismissSurvey): the startup update offer ("Update available · 0.177.3 → 0.178.0" / "› 1. Update now
 * (runs `npm install -g @openai/codex`)" / "2. Skip" / "3. Skip until next version" / "enter continue · esc skip",
 * update_prompt.rs) goes with Esc, Codex's own "skip" for this start (never "Update now", which installs, nor "Skip
 * until next version", which is the user's to choose). Lectern's host check says when Codex CLI is older than tested.
 * The key is bound to the offer's rows as read; a still-shown offer is tried again at most once, NOTICE_RETRY_MS later;
 * after a key whose effect is unknown, not again while it shows. Every other dialog that waits is a card.
 */
export const NOTICE_TRIES = 2, NOTICE_RETRY_MS = 5_000;

export class CodexNotices {
  private readonly tries = new PaneCache<{ at: number; tries: number }>();
  private readonly running = new Map<string, Promise<boolean>>();
  /** Skip the update offer on `paneId` (one at a time a pane); true once the box is back. */
  skip(paneId: string, driver: CodexDialogDriver, scope = paneId): Promise<boolean> {
    const running = this.running.get(scope);
    if (running) return running;
    const attempt = this.press(paneId, driver, scope).finally(() => this.running.delete(scope));
    this.running.set(scope, attempt);
    return attempt;
  }
  /** The pane shows no offer (any more). */
  forget(scope: string) { this.tries.delete(scope); }
  private async press(paneId: string, driver: CodexDialogDriver, scope: string): Promise<boolean> {
    const last = this.tries.get(scope);
    if (last && (last.tries >= NOTICE_TRIES || Date.now() - last.at < NOTICE_RETRY_MS)) return false;
    const frame = await driver.observe();
    const dialog = parseCodexScreen(frame).dialog;
    if (dialog?.kind !== 'update' || !offersKey(dialog.hints, 'esc', 'skip')) { this.tries.delete(scope); return false; }
    const tries = last?.tries ?? 0;
    this.tries.set(scope, { at: Date.now(), tries });
    let after: string;
    try { after = await driver.key(frame, dialog.span, ['Escape']); }
    catch (error) {
      // Refused, nothing sent: the next read looks again. Sent with no answer: not again while it shows.
      if (!(error instanceof CodexKeyNotSent)) this.tries.set(scope, { at: Date.now(), tries: NOTICE_TRIES });
      diagnostic.event('codex.notice.unsent', { paneId, sent: !(error instanceof CodexKeyNotSent) });
      return false;
    }
    this.tries.set(scope, { at: Date.now(), tries: tries + 1 });
    const screen = parseCodexScreen(after), closed = screen.dialog?.kind !== 'update' && (!!screen.composer || !!screen.dialog);
    if (closed) this.tries.delete(scope);
    diagnostic.event('codex.notice.skipped', { paneId, kind: 'update', closed, tries: tries + 1 });
    return closed;
  }
}
