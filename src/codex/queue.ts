// Codex CLI's queue (research/tui.md §5; 0.177.3): Tab during a reply queues a message ("• Queued follow-up inputs",
// "  ↳ text", a long one cut to three rows and "…"); each goes in as a turn of its own after the reply. Alt+↑ (its
// chat.edit_queued_message, also Shift+←) takes the LAST one back into the box, putting it in place of whatever the box
// held (that is lost). Esc stops the reply and puts every queued message, then the draft, into the box, one per line.
// Lectern takes them back one at a time (box empty first, emptied after each) and hands the text to its own box; its
// "send the queue now" is a steer (user's choice, 2026-12-12): taken back, then sent with Enter while the reply runs.
import type { CodexComposer, CodexPendingItem, CodexScreen } from './screen';
import { CodexKeyNotSent } from './dialog-keys';

const flat = (text: string) => text.replace(/\s+/gu, '');
/** The messages Lectern queued in a pane (its process: a restart forgets them), newest last, at most 32. */
export class CodexQueueMemory {
  private readonly panes = new Map<string, { pid: number; texts: string[] }>();
  note(pane: string, pid: number, text: string) {
    const kept = this.panes.get(pane), texts = kept?.pid === pid ? kept.texts : [];
    texts.push(text);
    this.panes.set(pane, { pid, texts: texts.slice(-32) });
    while (this.panes.size > 64) this.panes.delete(this.panes.keys().next().value!);
  }
  texts(pane: string, pid: number): string[] { const kept = this.panes.get(pane); return kept?.pid === pid ? [...kept.texts] : []; }
  /** Drop one record of each text (the newest), taken back or sent. */
  forget(pane: string, pid: number, texts: readonly string[]) {
    const kept = this.panes.get(pane);
    if (kept?.pid !== pid) return;
    for (const text of texts) { const at = kept.texts.lastIndexOf(text); if (at >= 0) kept.texts.splice(at, 1); }
  }
}

/** The text Lectern queued that a queue row shows (its rows joined, maybe cut to three and "…"): the newest such one
 * not in `used`. */
export function queuedOriginal(item: CodexPendingItem, recorded: readonly string[], used = new Set<number>()): number | undefined {
  const shown = flat(item.text.replace(/\n?\s*…\s*$/u, ''));
  for (let at = recorded.length - 1; at >= 0; at--) {
    if (used.has(at)) continue;
    const whole = flat(recorded[at]);
    if (item.truncated ? whole.startsWith(shown) && shown.length > 0 : whole === shown) return at;
  }
  return undefined;
}
/** What the box shows after a queued message came back into it: `original` (Lectern's own text) when the box shows
 * it, folded or whole; else the box's text when it shows all of it (a message queued in the terminal). */
export function withdrawnText(box: CodexComposer | undefined, original: string | undefined): string | undefined {
  if (!box || box.empty) return undefined;
  if (original !== undefined && (flat(box.text) === flat(original) || box.folded && /^\[Pasted Content \d+ chars\]/u.test(box.text.trim()))) return original;
  return box.folded ? undefined : box.text;
}
/** Whether the box holds the queue put back by a stop: `texts` (and nothing else), one per line as Codex joins them. */
export function holdsStoppedQueue(box: CodexComposer | undefined, texts: readonly string[]): boolean {
  return !!box && !box.empty && !box.folded && texts.length > 0 && flat(box.text) === flat(texts.join('\n'));
}

/** The keys a queue operation needs from the backend (CodexBackend): a capture with styles; a guarded key command bound
 * to rows `span` of `frame` (throws CodexKeyNotSent when refused, nothing sent); emptying the box of `text`. */
export interface CodexQueueKeys {
  capture(): Promise<string>;
  key(frame: string, span: { top: number; footer: number }, keys: string[]): Promise<string>;
  erase(frame: string, text: string): Promise<boolean>;
}
/** Why a queue operation stopped with nothing more done (said to the user): the screen is not as it must be, a key's
 * result is unknown, or a message came back that Lectern cannot read whole (it stays in Codex's box). */
export class CodexQueueStopped extends Error { constructor(readonly reason: 'screen' | 'unconfirmed' | 'unread' | 'questions') { super(reason); } }

/**
 * Take every queued message back, the last first: Alt+↑ into the empty box (the key bound to the queue and box rows as
 * read), the box seen holding it and one row fewer queued, its text taken (Lectern's own record, `recorded`, else the
 * box's), the box emptied, again. The reply ending meanwhile sends the first ones (`sent`: how many went, as turns).
 * Returns the texts taken, in queue order, and (`stopped`) why it stopped short; nothing taken and stopped: throws.
 * Never Esc (it stops the reply) nor Ctrl+C (an empty box quits Codex).
 */
export async function withdrawCodexQueue(keys: CodexQueueKeys, recorded: readonly string[], parse: (capture: string) => CodexScreen):
  Promise<{ texts: string[]; sent: number; stopped?: CodexQueueStopped['reason'] }> {
  const taken: string[] = [], used = new Set<number>();
  let frame = await keys.capture(), screen = parse(frame), sent = 0, refused = 0;
  const stop = (reason: CodexQueueStopped['reason']) => { if (!taken.length) throw new CodexQueueStopped(reason); return { texts: taken, sent, stopped: reason }; };
  if (!screen.pending?.queued.length) return stop('screen');
  while (screen.pending?.queued.length) {
    // Non-blocking questions waiting (async-view.ts): Alt+↑ would open them, not take a message back.
    if (screen.asyncSummary || screen.asyncView) return stop('questions');
    const queued = screen.pending.queued, box = screen.composer;
    if (!box?.empty || box.popup || screen.dialog || screen.panel) return stop('screen');
    try { frame = await keys.key(frame, { top: screen.pending.span.top, footer: box.span.bottom }, ['M-Up']); }
    catch (error) {
      if (!(error instanceof CodexKeyNotSent) || ++refused > 3) { if (taken.length) return stop('unconfirmed'); throw error; }
      frame = await keys.capture(); screen = parse(frame); continue;
    }
    for (let read = 0; read < 20 && parse(frame).composer?.empty !== false && parse(frame).pending?.queued.length; read++) { await delay(100); frame = await keys.capture(); }
    screen = parse(frame);
    const after = screen.pending?.queued.length ?? 0;
    // Nothing came back and nothing is queued: the reply ended and Codex sent them all.
    if (screen.composer?.empty) { if (after) return stop('unconfirmed'); sent += queued.length; break; }
    const at = queuedOriginal(queued.at(-1)!, recorded, used), text = withdrawnText(screen.composer, at === undefined ? undefined : recorded[at]);
    if (text === undefined) return stop('unread');
    if (at !== undefined) used.add(at);
    sent += Math.max(0, queued.length - 1 - after);
    if (!await keys.erase(frame, text)) return stop('unconfirmed');
    taken.unshift(text);
    frame = await keys.capture(); screen = parse(frame);
  }
  return { texts: taken, sent };
}
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
