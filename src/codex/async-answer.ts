import { t } from '../shared/i18n';
import { asyncReplyEnvelope, type AsyncQuestionAction, type AsyncQuestionTarget, type AsyncSettled } from '../shared/codex-async';
import { parseCodexScreen, type CodexScreen } from './screen';
import { ASYNC_OTHER_LABELS, asyncWords, type CodexAsyncView } from './async-view';
import { CodexKeyNotSent, KEY_EFFECT_MS } from './dialog-keys';
import { LARGE_PASTE } from './send';

/**
 * A click on a card of Codex CLI's non-blocking questions (shared/codex-async.ts) as keys in Codex's async question
 * view (async-view.ts), as the question card's clicks are (question-keys.ts): the pane and screen read once, then each
 * key in one target command bound to the rows it acts on, and its effect seen on the screen before the next (one round
 * trip over SSH each). While its turn runs Codex holds the question: Shift+← opens the view, Shift+← / Shift+→ move to
 * it (found by its words and answers; never Shift+← on the last, which takes back a queued message, nor Shift+→ on the
 * first unless to close), ↑/↓ to the answer, the field emptied with Ctrl+U and the text pasted, then Enter once (or
 * ^] to skip); the view closed again with Shift+→. Never Esc (it interrupts the turn). Codex no longer holding it while
 * its turn runs: skipped or answered in the terminal, or dropped by another message (`gone`). After the turn (Codex
 * drops its questions when it ends), the answer goes in as the message Codex's view would send, in its envelope.
 */
export interface CodexAsyncDriver {
  /** The session's pane (checked) and its screen with styles, in one command. */
  observe(): Promise<string>;
  capture(): Promise<string>;
  /** Keys bound to rows `span` of `frame`; the screen after them. CodexKeyNotSent: refused, nothing sent. */
  key(frame: string, span: { top: number; footer: number }, keys: string[]): Promise<string>;
  /** A bracketed paste bound to rows `span` of `frame`. */
  paste(frame: string, span: { top: number; footer: number }, text: string): Promise<string>;
  /** A message into the box, sent with Enter (a steer while a turn runs: CodexBackend.sendMessage). */
  send(text: string): Promise<void>;
}
/** The question as the conversation's records have it: asked in the turn that runs now (Codex should hold it), and its
 * place among the questions of that turn Codex still holds as Lectern counts them (1-based; where to look first). */
export interface CodexAsyncPlace { inTurn: boolean; expected?: number }
export interface CodexAsyncAnswer { settled: AsyncSettled; via: 'view' | 'message' | 'none' }
/** Why an answer stopped with nothing more sent: said to the user, the card stays. `unconfirmed`: a key's effect was not
 * seen (it may have gone). */
export class CodexAsyncStopped extends Error {
  constructor(readonly reason: 'screen' | 'unconfirmed' | 'current', message = t(reason === 'unconfirmed' ? 'codexAsync.unconfirmed'
    : reason === 'current' ? 'codexAsync.answerCurrentFirst' : 'codexAsync.screenChanged')) { super(message); }
}
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** How long a question Lectern read in the rollout may take to show on Codex's screen while its turn runs. */
const DRAWN_MS = 5000;
/** The view shows this question: its words (a long one may be cut at the bottom of its rows) and its answers. */
export function showsQuestion(view: CodexAsyncView | undefined, target: AsyncQuestionTarget): boolean {
  if (!view) return false;
  const shown = asyncWords(view.title), asked = asyncWords(target.title);
  if (!shown || !asked.startsWith(shown)) return false;
  if (!target.options.length) return !view.options.length;
  return view.options.length === target.options.length + 1 && target.options.every((label, index) => asyncWords(view.options[index].label) === asyncWords(label));
}
const placeOf = (view: CodexAsyncView) => ({ index: view.progress?.index ?? 1, total: view.progress?.total ?? 1 });
/** The Other row (or the field) holds no draft. */
export const emptyDraft = (view: CodexAsyncView) => view.field ? !view.field.text : !!view.options.at(-1) && (view.options.at(-1)!.dim || ASYNC_OTHER_LABELS.includes(view.options.at(-1)!.label));
/** What the Other row (or the field) shows of its draft. */
const draftOf = (view: CodexAsyncView) => view.field ? view.field.text : view.options.at(-1)?.label ?? '';
/** Codex's key names in its hints, as tmux's (only the defaults and their usual alternatives: other keys stop). Codex
 * names modifiers by platform (tui/src/key_hint.rs): macOS "⇧←", "⌥↑", "⌃]"; Linux "shift+←", "alt+↑", "^]"; others
 * "ctrl+]". A Codex on a Mac shows the Mac's names whatever machine Lectern runs on. */
export const TMUX_KEYS: Record<string, string> = { 'shift+←': 'S-Left', 'shift+→': 'S-Right', 'alt+↑': 'M-Up', 'alt+↓': 'M-Down', '^]': 'C-]', 'ctrl+]': 'C-]',
  '⇧←': 'S-Left', '⇧→': 'S-Right', '⌥↑': 'M-Up', '⌥↓': 'M-Down', '⌃]': 'C-]', enter: 'Enter' };
/** The key a hint ("shift+← next question") names for `label`; undefined when none (or one Lectern does not know). */
export const hintKey = (hints: string[], label: string) => {
  const hint = hints.find(tip => tip.endsWith(` ${label}`));
  return hint === undefined ? undefined : TMUX_KEYS[hint.slice(0, -label.length - 1).toLowerCase()];
};
const viewSpan = (screen: CodexScreen) => screen.asyncView && { top: screen.asyncView.span.top, footer: screen.asyncView.span.bottom };
/** The pasted answer shows in the field: whole, folded (a long paste), or (a field full of it) its end. */
export function pasteShown(view: CodexAsyncView | undefined, text: string): boolean {
  if (!view || view.options.length && !view.options.at(-1)?.focused) return false;
  const shown = draftOf(view), chars = [...text].length;
  if (chars > LARGE_PASTE) return /^\[Pasted Content (\d+) chars\](?: #\d+)?$/u.exec(shown.trim())?.[1] === String(chars);
  return asyncWords(shown) === asyncWords(text) || shown.split('\n').length >= 8 && !!asyncWords(shown) && asyncWords(text).endsWith(asyncWords(shown));
}

export async function answerCodexAsync(driver: CodexAsyncDriver, target: AsyncQuestionTarget, action: AsyncQuestionAction, place: CodexAsyncPlace,
  effectMs = KEY_EFFECT_MS, drawnMs = DRAWN_MS): Promise<CodexAsyncAnswer> {
  const answer = action.kind === 'option' ? action.label : action.kind === 'other' ? action.text : undefined;
  if (action.kind === 'option' && !target.options.includes(action.label)) throw new CodexAsyncStopped('screen');
  let frame = await driver.observe(), screen = parseCodexScreen(frame), opened = false;
  const settle = async <T>(test: (now: CodexScreen) => T | undefined): Promise<T | undefined> => {
    for (const end = Date.now() + effectMs; ;) {
      const value = test(screen);
      if (value !== undefined || Date.now() >= end) return value;
      await delay(60);
      frame = await driver.capture(); screen = parseCodexScreen(frame);
    }
  };
  /** Keys bound to the rows `spanOf` names on the screen as last read; refused (nothing sent), read again: the same rows
   * (by `same`) take it, three times at most. */
  const press = async (keys: string[] | { text: string }, spanOf: (now: CodexScreen) => { top: number; footer: number } | undefined, same: (now: CodexScreen) => boolean) => {
    for (let attempt = 0; ; attempt++) {
      const span = spanOf(screen);
      if (!span) throw new CodexAsyncStopped('screen');
      try {
        frame = Array.isArray(keys) ? await driver.key(frame, span, keys) : await driver.paste(frame, span, keys.text);
        screen = parseCodexScreen(frame); return;
      } catch (error) {
        if (!(error instanceof CodexKeyNotSent)) throw error;
        if (attempt >= 2) throw new CodexAsyncStopped('screen');
        await delay(100);
        frame = await driver.capture(); screen = parseCodexScreen(frame);
        if (!same(screen)) throw new CodexAsyncStopped('screen');
      }
    }
  };
  const stopped = (reason: CodexAsyncStopped['reason'] = 'screen') => new CodexAsyncStopped(reason);
  /** Shift+→ until the box is back (from the first question it closes the view), each step seen. */
  const closeView = async () => {
    for (let guard = 0; guard < 40 && screen.asyncView; guard++) {
      const { index } = placeOf(screen.asyncView), key = hintKey(screen.asyncView.hints, index > 1 ? 'prev question' : 'main prompt');
      if (!key) throw stopped();
      await press([key], viewSpan, now => !!now.asyncView && placeOf(now.asyncView).index === index);
      if (!await settle(now => now.asyncView ? placeOf(now.asyncView).index === index - 1 || undefined : now.composer ? true : undefined)) throw stopped('unconfirmed');
    }
  };
  // While its turn runs Codex keeps its questions (it drops them at the turn's end, or when another message goes): none
  // on screen yet is waited for. The rollout has a question before the screen on a loaded machine (macOS CI read none,
  // said "gone" and pressed nothing); a turn that ends meanwhile dropped them, answered below by a message.
  for (const end = Date.now() + drawnMs; place.inTurn && screen.busy && !screen.asyncView && !screen.asyncSummary && Date.now() < end;) {
    await delay(100); frame = await driver.capture(); screen = parseCodexScreen(frame);
  }
  // Codex holds no question now: after its turn (it dropped them), or while its turn runs, dropped already.
  if (!screen.asyncView && !screen.asyncSummary) {
    if (place.inTurn && screen.busy) return { settled: { state: 'gone' }, via: 'none' };
    if (action.kind === 'skip') return { settled: { state: 'skipped' }, via: 'none' };
    if (!screen.composer || screen.dialog || screen.panel || screen.view) throw new CodexAsyncStopped('screen', t('controller.nativeInputBusyWait'));
    await driver.send(asyncReplyEnvelope([{ ...target, question: target.title, answer: answer! }]));
    return { settled: { state: 'answered', answer }, via: 'message' };
  }
  try {
    // Collapsed: the key its hint names, bound to that hint row, opens the view.
    if (!screen.asyncView) {
      const open = TMUX_KEYS[screen.asyncSummary!.key?.toLowerCase() ?? ''];
      if (!open || screen.dialog) throw stopped();
      const hintRow = (now: CodexScreen) => now.asyncSummary && !now.asyncView && now.asyncSummary.key ? { top: now.asyncSummary.span.bottom, footer: now.asyncSummary.span.bottom } : undefined;
      await press([open], hintRow, now => !!hintRow(now));
      opened = true;
      if (!await settle(now => now.asyncView ? true : undefined)) throw stopped('unconfirmed');
    }
    // To the question: from where the view is, towards where Lectern expects it, then the other way; one step each.
    const start = placeOf(screen.asyncView!), checked = new Set<number>(), forward = !place.expected || place.expected >= start.index;
    for (let moves = 0; !showsQuestion(screen.asyncView, target); moves++) {
      const view = screen.asyncView;
      if (!view || moves > 64) throw stopped();
      const { index, total } = placeOf(view);
      if (total < start.total) throw stopped();
      checked.add(index);
      const left = Array.from({ length: total }, (_, at) => at + 1).filter(at => !checked.has(at));
      if (!left.length) {
        // Not among those Codex holds: handled in the terminal (or dropped) while its turn runs; else it is an earlier
        // turn's, and a message now would drop this turn's questions from Codex's view.
        await closeView();
        if (place.inTurn) return { settled: { state: 'gone' }, via: 'none' };
        throw stopped('current');
      }
      const ahead = left.filter(at => forward ? at > index : at < index);
      const goal = ahead.length ? (forward ? Math.min(...ahead) : Math.max(...ahead)) : (forward ? Math.max(...left) : Math.min(...left));
      const step = goal > index ? 1 : -1, key = hintKey(view.hints, step > 0 ? 'next question' : 'prev question');
      if (!key) throw stopped();
      await press([key], viewSpan, now => !!now.asyncView && placeOf(now.asyncView).index === index && asyncWords(now.asyncView.title) === asyncWords(view.title));
      if (!await settle(now => now.asyncView && placeOf(now.asyncView).index === index + step ? true : undefined)) throw stopped('unconfirmed');
    }
    const here = (now: CodexScreen) => showsQuestion(now.asyncView, target);
    // The answer's row (Codex's Other for a written one), one ↑/↓ at a time.
    if (action.kind !== 'skip' && screen.asyncView!.options.length) {
      const row = action.kind === 'option' ? target.options.indexOf(action.label) : screen.asyncView!.options.length - 1;
      for (let guard = 0; ; guard++) {
        const focused = screen.asyncView!.options.findIndex(option => option.focused);
        if (focused === row) break;
        if (focused < 0 || guard > 40) throw stopped();
        const want = focused + (row > focused ? 1 : -1);
        await press([row > focused ? 'Down' : 'Up'], viewSpan, now => here(now) && now.asyncView!.options[focused]?.focused === true);
        if (!await settle(now => here(now) && now.asyncView!.options[want]?.focused ? true : undefined)) throw stopped('unconfirmed');
      }
    }
    if (action.kind === 'other') {
      // A draft there (typed in the terminal): emptied first, Ctrl+U a line at a time, each seen.
      for (let tries = 0; !emptyDraft(screen.asyncView!); tries++) {
        if (tries >= 8) throw new CodexAsyncStopped('screen', t('codexAsync.draftThere'));
        const before = draftOf(screen.asyncView!);
        await press(['C-u'], viewSpan, now => here(now) && draftOf(now.asyncView!) === before);
        if (!await settle(now => here(now) && draftOf(now.asyncView!) !== before ? true : undefined)) throw stopped('unconfirmed');
      }
      await press({ text: action.text }, viewSpan, now => here(now) && emptyDraft(now.asyncView!));
      if (!await settle(now => here(now) && pasteShown(now.asyncView, action.text) ? true : undefined)) throw stopped('unconfirmed');
    }
    // Enter (or skip) once: the question leaves the view (the next one in its place, or the box back).
    const view = screen.asyncView!, before = placeOf(view), key = action.kind === 'skip' ? hintKey(view.hints, 'skip') : 'Enter';
    if (!key) throw stopped();
    await press([key], viewSpan, now => here(now) && (action.kind !== 'other' || pasteShown(now.asyncView, action.text)));
    const done = await settle(now => {
      if (now.asyncView?.flash) return 'flash' as const;
      if (now.asyncView) return placeOf(now.asyncView).total < before.total || !showsQuestion(now.asyncView, target) ? 'left' as const : undefined;
      return now.composer ? 'left' as const : undefined;
    });
    // "Scroll to read the entire option", "Answer too long": Codex sent nothing.
    if (done === 'flash') throw new CodexAsyncStopped('screen', t('codexAsync.refused', { reason: screen.asyncView!.flash! }));
    if (!done) throw stopped('unconfirmed');
    await closeView();
    return { settled: action.kind === 'skip' ? { state: 'skipped' } : { state: 'answered', answer }, via: 'view' };
  } catch (error) {
    // Stopped short: the view closed again when the screen (read afresh) shows it, each key bound to its rows and seen;
    // no key on anything else. The box must come back for the next message.
    if (opened || screen.asyncView) {
      frame = await driver.capture().catch(() => ''); screen = parseCodexScreen(frame);
      if (screen.asyncView) await closeView().catch(() => {});
    }
    throw error;
  }
}
