import { boxHolds, canInterruptTurn, turnComposer, readRewind, focusedTurnCommandDescription, queueHintShown } from '../core/turn-controls';
import { queuedText, screenText, takenBack } from '../core/queued-input';
import { classifySessionScreen, stripTerminalEscapes, terminalCells } from '../core/screen';
import { isIdleEmptyComposer } from '../core/settings-screen';
import { parseTurnProgress } from '../core/turn-progress';
import { rewindChoices, rowChoice, type RewindChoice, type RewindMenu, type TurnAction } from '../shared/turn-controls';
import { t } from '../shared/i18n';
import { goalCommand } from '../shared/native-commands';
import { keysNotSent, TranscriptChangedNoKeys } from './native-settings';

interface TurnFrame { paneId: string; panePid: number; viewport: string; nativeStatus?: string }
interface RewindObservation extends TurnFrame { earlierViewport: string }
export const MAX_REWIND_BATCH = 50;
/** Ctrl+U per guarded command at most: one a row and one a line break of the draft (more rounds for a taller one). */
export const MAX_ERASE_BATCH = 400;
export interface TurnDriver {
  frame(): Promise<TurnFrame>;
  /** `close` is Esc in the rewind menu like `cancel`, but not bound to the transcript revision
   * a rewind was chosen from: Lectern closes the menu it opened after the rewind failed. */
  /** `pull` is Up in the input box (Claude Code's own history or queue, not a menu); `count` repeats `erase` (Ctrl+U) in the one command. */
  keyForTurn(key: 'queue' | 'steer' | 'stop' | 'up' | 'down' | 'accept' | 'cancel' | 'close' | 'submit' | 'clear' | 'erase' | 'switchSession' | 'pull', footerOnly?: boolean, observeAfter?: boolean | number, count?: number): Promise<void | TurnFrame>;
  pasteForTurn(text: string, footerOnly: boolean, observeAfter?: boolean): Promise<void | TurnFrame>;
  /** Type `text` key by key into the field of the menu shown (a rewind summary's context); the frame after. */
  typeForTurn?(text: string): Promise<TurnFrame>;
  /** A key in Claude Code's /btw panel (Esc, Down `count` times, f, x), bound to the panel as read
   * (`footerOnly`: its hints, while the answer's spinner turns); the frame after `observeAfter` ms. */
  btwKey?(key: 'close' | 'down' | 'home' | 'fork' | 'clear', count: number, footerOnly: boolean, observeAfter?: number): Promise<TurnFrame | void>;
  rewindBatch?: {
    move(key: 'up' | 'down', count: number): Promise<RewindObservation>;
    observe(): Promise<RewindObservation>;
  };
}
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** What a stop types into Claude Code's empty box so that it keeps the prompt (`keepPrompt`). */
export const STOP_PLACEHOLDER = '.';
const changed = () => new Error(t('native.screenChanged'));
/** The awaited screen did not come (as opposed to a changed terminal or session). */
class NotYetConfirmed extends Error { constructor() { super(t('native.commandUnconfirmed')); } }

/**
 * Send one key or paste of a turn action or fork. The driver binds it to the frame
 * (or menu region) it was chosen from, and Claude Code repaints on its own meanwhile:
 * a streaming reply, a one-time note appended to the transcript (2.1.329's auto mode
 * introduction), or the 5 s "ctrl+y to paste deleted text" hint after Ctrl+U giving
 * way to the effort label again. The guard then refuses before sending anything.
 * Only that explicit refusal is retried, at most `attempts` times in all, and only
 * once `recheck` has read a fresh frame that still allows the same input (the retry
 * is bound to that frame). If the recheck fails, the refusal stands. A failure after
 * the guard passed, or a changed transcript record, is never repeated.
 */
export async function sendGuarded<T>(dispatch: () => Promise<T>, recheck: () => Promise<unknown>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await dispatch(); }
    catch (error) {
      if (attempt >= attempts || !keysNotSent(error) || error instanceof TranscriptChangedNoKeys) throw error;
      // Claude Code rewrites its session record as a menu opens and moves; let a write land before reading again.
      await delay(100 * attempt);
      try { await recheck(); } catch { throw error; }
    }
  }
}
/**
 * Lectern typed the slash command `command` into an empty input box and cannot go on: the
 * completion that identifies it is not shown, or Enter stays refused. Take it out again
 * rather than leave a half-done command in the terminal (the chat box would only say there
 * is a draft there). The erase (Ctrl+U) is bound to a frame whose input box holds exactly
 * that command; `read` checks the pane's identity. True once the input box is empty again.
 */
export async function withdrawCommand(driver: Pick<TurnDriver, 'keyForTurn'>, command: string, read: () => Promise<string>): Promise<boolean> {
  const typed = (view: string) => { const editor = turnComposer(view); return !!editor && !editor.empty && editor.text === command && classifySessionScreen(view).status !== 'waiting'; };
  const settle = async (test: (view: string) => boolean) => {
    for (const ms of [40, 80, 150, 270, 450]) { await delay(ms); if (test(await read())) return true; }
    return false;
  };
  try {
    if (!typed(await read())) return false;
    await sendGuarded(() => driver.keyForTurn('erase'), async () => { if (!await settle(typed)) throw changed(); });
    return await settle(isIdleEmptyComposer);
  } catch { return false; }
}
/** The error for a typed `command` that was not run, after `withdrawCommand`. */
export const notRunError = (command: string, cleared: boolean, refused: boolean) => new Error(t(refused
  ? cleared ? 'native.slashCommandNotSubmitted' : 'native.slashCommandNotSubmittedLeft'
  : cleared ? 'native.slashCommandUnconfirmed' : 'native.slashCommandUnconfirmedLeft', { command }));

const validText = (text: unknown): text is string => typeof text === 'string' && !!text.trim() && text.length <= 100000 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text);
// The native editor soft-wraps long drafts (CJK by display width) and indents
// continuation rows, so a pasted single line comes back as several. The editor was
// verified empty before the paste: its visible characters identify the draft.
const visible = (s: string) => s.replace(/\s+/gu, '');
export function sameDraft(rendered: string, text: string) { return visible(rendered) === visible(text); }

// What the native /rewind completion says: 2.1.300–2.1.321, then 2.1.326–2.1.330.
const rewindDescription = /^(?:Restore the code and\/or conversation to a previous point|Restore earlier code, conversation, or both)$/;

/** `prompts` is Claude Code's whole /rewind list as Lectern reads it from the transcript, labels
 * oldest first (MessageDisplay.rewindPoints: prompts and listed local commands); `index` the target. */
/** The rewind list as Lectern knows it: `prompts` in order, the target's `index` among them. `partial`:
 * only the list's newest rows (history not read back to its start); the native rows above them are
 * counted from the bottom of the native list and left unchecked. */
/** `withdrawable`: the last prompt has nothing after it in the transcript. Claude Code may have taken it back
 * into its box (stopped before any output, with Esc or the stop button): its record stays, written as
 * usual, but it leaves the /rewind list, and nothing in the transcript says so. */
export interface RewindTarget { index: number; prompts: string[]; partial?: boolean; withdrawable?: boolean }
const mismatch = () => new Error(t('native.rewindMismatch'));
/** The transcript changed after the rewind was chosen, before its next key, and the terminal is
 * back as it was (nothing typed, or the typed /rewind or the opened menu taken out again): nothing
 * was rewound, and choosing again from a fresh read is safe. */
export class RewindRecordChanged extends Error { constructor(message = t('native.rewindRecordChanged')) { super(message); } }
/** A rewind's key was refused before it took effect (nothing sent) and the menu closed again: like a
 * changed record, choosing again from a fresh read is safe. */
export class RewindKeysRefused extends RewindRecordChanged {}
// Compare the actual native list offsets, not text lookup or a GUI page index.
// Native list labels have one line; the confirmation quote has up to three.
// A truncated label is usable only if its visible prefix identifies one distinct
// prompt text on this branch. Exact duplicates are distinguished by the ordinal.
const promptText = (s: string) => s.trim().replace(/\s+/gu, ' ');
function checkpointText(rendered: string, original: string, prompts: string[]) {
  const label = promptText(rendered), text = promptText(original);
  if (label === text) return true;
  const shortened = /(?:…|\.\.\.)$/u.test(label);
  const prefix = shortened ? label.replace(/(?:…|\.\.\.)$/u,'').trimEnd() : label;
  if (!prefix || !text.startsWith(prefix) || !shortened && prefix !== promptText(original.split(/\r?\n/,1)[0])) return false;
  return !prompts.some(p => promptText(p) !== text && promptText(p).startsWith(prefix));
}
/** The focused row's position in `prompts` once the whole list is verified (the bottom "(current)" row is `prompts.length`). */
function listPosition(menu: RewindMenu, prompts: string[], partial?: boolean) {
  const before = menu.before ?? 0, after = menu.after ?? 0;
  const offset = before + menu.rows.length + after - 1 - prompts.length;
  if (menu.stage !== 'checkpoint' || offset < 0 || !partial && offset !== 0) throw mismatch();
  for (const [i, row] of menu.rows.entries()) {
    const at = before + i - offset;
    if (at === prompts.length ? row.label !== '(current)' : row.label === '(current)' ||
        at >= 0 && !checkpointText(row.label, prompts[at], prompts)) throw mismatch();
  }
  return before + menu.focused - offset;
}
/** The focused row's position in `target.prompts` (the bottom "(current)" row is `prompts.length`). */
export function checkpointPosition(menu: RewindMenu, target: RewindTarget) {
  const { prompts, index } = target;
  if (index < 0 || index >= prompts.length) throw mismatch();
  try { return listPosition(menu, prompts, target.partial); }
  catch (error) {
    if (!target.withdrawable) throw error;
    // Taken back: every other row must still line up, and the rows above keep their positions.
    const position = listPosition(menu, prompts.slice(0, -1), target.partial);
    if (index === prompts.length - 1) throw new Error(t('native.rewindWithdrawn'));
    return position;
  }
}

/** A turn action as the controller hands it to the backend: withdrawQueue with `expected`, Claude Code's queue by its
 * records (MessageDisplay.queuedOriginals), to read the box against and to hand back as written. */
export type NativeTurnAction = TurnAction | { kind: 'withdrawQueue'; expected: readonly string[] };
/** The rows a box scrolled past the start of its draft hides: "─── ↑ 16 more ───" as its upper border (`top`). */
const hiddenRows = (view: string, top: number) => Number(/[↑] (\d+) more/u.exec(stripTerminalEscapes(view).split('\n')[top] ?? '')?.[1] ?? 0);
/** The pane's columns: the input box's upper border spans them. */
const paneColumns = (view: string, top: number) => terminalCells((stripTerminalEscapes(view).split('\n')[top] ?? '').replace(/\u00a0/gu, ' ').trimEnd());

export async function performTurnAction(driver: TurnDriver, pane: string, pid: number, action: NativeTurnAction, target?: RewindTarget, assertCurrent?: () => void): Promise<{ restoredDraft?: string; partial?: boolean; message?: string; choice?: RewindChoice; withdrawn?: string; alreadySent?: boolean } | undefined> {
  const verify = (frame: TurnFrame) => {
    if (frame.paneId !== pane || frame.panePid !== pid) throw new Error(t('native.terminalChanged'));
    return frame;
  };
  const inspect = async () => verify(await driver.frame());
  const waitFor = async (test: (frame: TurnFrame) => boolean, observed?: TurnFrame | void) => {
    if (observed && test(verify(observed))) return observed;
    for (const ms of [30, 60, 100, 160, 250, 400, 600]) {
      await delay(ms);
      const frame = await inspect();
      if (test(frame)) return frame;
    }
    throw new NotYetConfirmed();
  };
  // Every key and paste goes through sendGuarded with the precondition it was chosen
  // under: a streaming reply redraws constantly, and under load the guard can catch a
  // half-drawn frame more than once. In the rewind menu the guard covers only the menu,
  // so its keys repeat only while the parsed menu (rows, focus, stage) is unchanged.
  const press = (key: Parameters<TurnDriver['keyForTurn']>[0], footerOnly: boolean | undefined, still: (frame: TurnFrame) => boolean, observeAfter?: boolean | number, count?: number) =>
    sendGuarded(() => driver.keyForTurn(key, footerOnly, observeAfter, ...count === undefined ? [] : [count]), () => waitFor(still));
  const paste = (text: string, footerOnly: boolean, still: (frame: TurnFrame) => boolean, observeAfter?: boolean) =>
    sendGuarded(() => driver.pasteForTurn(text, footerOnly, observeAfter), () => waitFor(still));
  const onMenu = (menu: RewindMenu) => (frame: TurnFrame) => readRewind(frame.viewport)?.signature === menu.signature;
  const moveTo = async (menu: RewindMenu, index: number, positionOf: (menu: RewindMenu) => number) => {
    const batch = driver.rewindBatch;
    let position = positionOf(menu), corrections = 0;
    while (position !== index) {
      const key = position > index ? 'up' : 'down';
      const count = Math.min(Math.abs(index - position), batch ? MAX_REWIND_BATCH : 1);
      const expected = position + (key === 'up' ? -count : count);
      const earlier = menu;
      const readPosition = (view: string) => {
        const observed = readRewind(view);
        if (!observed || observed.stage !== earlier.stage) throw mismatch();
        return { menu: observed, position: positionOf(observed) };
      };
      if (batch) {
        let pair = await sendGuarded(() => { assertCurrent?.(); return batch.move(key, count); }, () => waitFor(onMenu(earlier)));
        // A partially processed batch never authorizes more keys. Observe only
        // until both captures from the target agree on the verified ordinal.
        let unexpected: string | undefined;
        for (let attempt = 0; ; attempt++) {
          verify(pair);
          const first = readPosition(pair.earlierViewport);
          const second = readPosition(pair.viewport);
          const stable = first.menu.signature === second.menu.signature;
          if (stable && (second.position === expected || unexpected === second.menu.signature)) {
            menu = second.menu;
            position = second.position;
            break;
          }
          // A repaint can pause at an intermediate ordinal. An unexpected
          // landing needs another unchanged observation before sending more.
          unexpected = stable ? second.menu.signature : undefined;
          if (attempt === 4) throw new NotYetConfirmed();
          pair = await batch.observe();
        }
      } else {
        assertCurrent?.();
        const observed = await press(key, undefined, onMenu(earlier), true);
        const frame = await waitFor(f => {
          const next = readRewind(f.viewport);
          return !!next && next.signature !== earlier.signature;
        }, observed);
        ({ menu, position } = readPosition(frame.viewport));
      }
      if (position !== expected && (!batch || ++corrections > 3)) throw mismatch();
    }
    return menu;
  };
  const withdraw = (command: string) => withdrawCommand(driver, command, async () => (await inspect()).viewport);
  const available = (frame: TurnFrame) => frame.nativeStatus !== 'waiting' && frame.nativeStatus !== 'busy'
    && classifySessionScreen(frame.viewport).status !== 'waiting' && !readRewind(frame.viewport);
  const openRewind = async () => {
    const text = '/rewind';
    const empty = (frame: TurnFrame) => available(frame) && isIdleEmptyComposer(frame.viewport);
    const typed = (frame: TurnFrame) => {
      const editor = turnComposer(frame.viewport);
      return !!editor && !editor.empty && sameDraft(editor.text, text) && available(frame)
        && rewindDescription.test(focusedTurnCommandDescription(frame.viewport, text) ?? '');
    };
    if (!empty(await inspect())) throw changed();
    const pasted = await paste(text, false, f => empty(f) && turnComposer(f.viewport)?.empty === true, true);
    try { await waitFor(typed, pasted); }
    catch (error) {
      if (!(error instanceof NotYetConfirmed)) throw error;
      throw notRunError(text, await withdraw(text), false);
    }
    let submitted: TurnFrame | void;
    try { submitted = await press('submit', false, typed, true); }
    catch (error) {
      if (!keysNotSent(error)) throw error;
      const cleared = await withdraw(text);
      if (cleared && error instanceof TranscriptChangedNoKeys) throw error;
      throw notRunError(text, cleared, true);
    }
    return waitFor(f => readRewind(f.viewport)?.stage === 'checkpoint', submitted);
  };
  // Lectern opened the menu for a rewind it could not finish: back out again (Esc from the
  // confirmation to the list, then out of the list; Esc never restores anything) and wait for the
  // idle, empty input box /rewind was typed into. The error says whether that worked.
  const closeOpenedMenu = async (error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    try {
      for (let step = 0; step < 3; step++) {
        const menu = readRewind((await inspect()).viewport);
        if (!menu) break;
        await press('close', undefined, onMenu(menu));
        await waitFor(f => !onMenu(menu)(f));
      }
      await waitFor(f => !readRewind(f.viewport) && f.nativeStatus !== 'waiting' && isIdleEmptyComposer(f.viewport));
    } catch { return new Error(t('native.rewindMenuLeftOpen', { detail })); }
    // Refused before any key took effect (a guard saw the screen, the panes or the record change), and the
    // menu is closed again: nothing was rewound, so the controller may choose once more from a fresh read.
    return error instanceof TranscriptChangedNoKeys ? new RewindRecordChanged()
      : keysNotSent(error) ? new RewindKeysRefused(t('native.rewindMenuClosed', { detail })) : new Error(t('native.rewindMenuClosed', { detail }));
  };
  /**
   * Focus `choice` on the confirmation one row at a time, each move read back (the page changes with
   * the focus: what the choice does, a summary's context field; up to 2.1.321 the rows scroll), and
   * type a summary's context into its field.
   */
  const pickChoice = async (page: RewindMenu, choice: RewindChoice, context?: string) => {
    const order = rewindChoices(page), target = order.indexOf(choice);
    const at = (candidate: RewindMenu) => order.indexOf(rowChoice(candidate.rows[candidate.focused]?.label ?? '') as RewindChoice);
    if (target < 0 || at(page) < 0) throw mismatch();
    let menu = page;
    for (let step = 0; at(menu) !== target; step++) {
      if (step > order.length) throw mismatch();
      const earlier = menu, key = at(earlier) < target ? 'down' : 'up';
      const observed = await press(key, undefined, onMenu(earlier), true);
      const frame = await waitFor(f => { const next = readRewind(f.viewport);
        return next?.stage === 'confirm' && next.message === earlier.message && at(next) !== at(earlier); }, observed);
      menu = readRewind(frame.viewport)!;
      if (at(menu) !== at(earlier) + (key === 'down' ? 1 : -1)) throw mismatch();
    }
    const typed = context?.trim();
    if (typed && choice.startsWith('Summarize')) {
      if (!driver.typeForTurn || typed.length > 2000 || /[\x00-\x1f\x7f]/u.test(typed)) throw new Error(t('native.enterValidMessage'));
      const earlier = menu;
      const observed = await sendGuarded(() => driver.typeForTurn!(typed), () => waitFor(onMenu(earlier)));
      const frame = await waitFor(f => readRewind(f.viewport)?.rows.some(row => row.input !== undefined && sameDraft(row.input, typed)) === true, observed);
      menu = readRewind(frame.viewport)!;
    }
    return menu;
  };
  if (action?.kind === 'rewindTo' || (action?.kind === 'restore' || action?.kind === 'checkpoint') && target) {
    if (!target) throw mismatch();
    const text = target.prompts[target.index];
    if (!text) throw mismatch();
    const confirmation = (menu?: RewindMenu) => menu?.stage === 'confirm' && checkpointText(menu.message ?? '', text, target.prompts);
    // Verify the whole list and distinguish duplicate labels by the absolute ordinal.
    const chooseCheckpoint = async (frame: TurnFrame) => {
      let menu = readRewind(frame.viewport);
      if (!menu) throw mismatch();
      menu = await moveTo(menu, target.index, candidate => checkpointPosition(candidate, target));
      assertCurrent?.();
      const observed = await press('accept', undefined, onMenu(menu), true);
      frame = await waitFor(f => readRewind(f.viewport)?.stage === 'confirm', observed);
      menu = readRewind(frame.viewport);
      if (!confirmation(menu)) throw mismatch();
      return menu!;
    };
    if (action.kind === 'rewindTo') {
      // Only a transcript change refused before /rewind was typed, or with it taken out again, is "nothing done".
      let opened: TurnFrame;
      try { opened = await openRewind(); }
      catch (error) { throw error instanceof TranscriptChangedNoKeys ? new RewindRecordChanged() : error; }
      try { await chooseCheckpoint(opened); }
      catch (error) { throw await closeOpenedMenu(error); }
      return;
    }
    if (action.kind === 'checkpoint') {
      const frame = await inspect();
      if (readRewind(frame.viewport)?.signature !== action.signature) throw mismatch();
      try { await chooseCheckpoint(frame); }
      catch (error) { throw await closeOpenedMenu(error); }
      return;
    }
    const opened = readRewind((await inspect()).viewport);
    if (!confirmation(opened) || opened!.signature !== action.signature) throw mismatch();
    // Even identical prompts produce identical confirmation pages. Return to
    // the list and verify the actual focused ordinal before any restore.
    const observed = await press('cancel', undefined, onMenu(opened!), true);
    const frame = await waitFor(f => readRewind(f.viewport)?.stage === 'checkpoint', observed);
    const list = readRewind(frame.viewport)!;
    if (checkpointPosition(list, target) !== target.index) throw mismatch();
    const menu = await chooseCheckpoint(frame);
    assertCurrent?.();
    const asked = action.kind === 'restore' ? action : undefined;
    return performTurnAction(driver, pane, pid, { kind: 'restore', signature: menu.signature, choice: asked?.choice, context: asked?.context }, undefined, assertCurrent);
  }
  if (action?.kind === 'openRewind') { await openRewind(); return; }
  const initial = await inspect();
  const editor = turnComposer(initial.viewport);
  // Once a draft is pasted Claude hides its interrupt hint; the boxed editor,
  // native busy record and current working frame prove the same chat still owns it.
  const running = (frame: TurnFrame) => {
    const current = turnComposer(frame.viewport);
    const status = classifySessionScreen(frame.viewport).status;
    return !!current && frame.nativeStatus !== 'waiting' && status !== 'waiting' &&
      (current.running || frame.nativeStatus === 'busy' && status === 'working');
  };
  if (!action || typeof action !== 'object') throw changed();
  if (action.kind === 'stop') {
    if (!canInterruptTurn(initial.viewport, initial.nativeStatus, editor)) throw changed();
    const interruptible = (frame: TurnFrame) => canInterruptTurn(frame.viewport, frame.nativeStatus, turnComposer(frame.viewport));
    // Claude Code takes the prompt back (nothing answered yet) only with its box empty and nothing queued.
    const mayTakeBack = !!editor?.empty && !editor.queued.length;
    // Lectern's box holds a draft: as with one in Claude Code's box, the prompt stays (interrupted).
    const placeholder = action.keepPrompt === true && mayTakeBack;
    const holdsPlaceholder = (frame: TurnFrame) => turnComposer(frame.viewport)?.text === STOP_PLACEHOLDER;
    if (placeholder) {
      await paste(STOP_PLACEHOLDER, true, frame => turnComposer(frame.viewport)?.empty === true && running(frame));
      await waitFor(frame => holdsPlaceholder(frame) && interruptible(frame));
    }
    // Claude Code repaints some 0.1 s after Esc: read the screen in the same command, a little later.
    const observed = await press('stop', true, placeholder ? frame => holdsPlaceholder(frame) && interruptible(frame) : interruptible, 120);
    // Stopped: the spinner is gone. Claude Code can stay busy (background subagents), so its status does not count.
    const stopped = (frame: TurnFrame) => { const current = turnComposer(frame.viewport);
      return !!current && !current.running && frame.nativeStatus !== 'waiting' && classifySessionScreen(frame.viewport).status !== 'working'; };
    let frame = observed && stopped(verify(observed)) ? observed : undefined;
    for (const ms of [60, 120, 250, 400]) {
      if (frame) break;
      await delay(ms);
      const next = await inspect();
      if (stopped(next)) frame = next;
    }
    if (placeholder) {
      if (frame && holdsPlaceholder(frame)) {
        try {
          await press('erase', true, next => holdsPlaceholder(next) && stopped(next));
          await waitFor(next => turnComposer(next.viewport)?.empty === true);
        } catch { throw new Error(t('native.stopPlaceholderLeft', { text: STOP_PLACEHOLDER })); }
      }
      return;
    }
    // The box as the stop left it: the prompt taken back, or empty (the controller tells them apart).
    const current = frame && mayTakeBack ? turnComposer(frame.viewport) : undefined;
    return current && !current.empty ? { restoredDraft: current.text, ...(current.partial && { partial: true }) } : undefined;
  }
  // "Send now" cannot interrupt /compact: Claude Code holds the message until the
  // summary is written. Only a plain queue is honest while it compacts.
  if ((action.kind === 'flushQueue' || action.kind === 'steer') && parseTurnProgress(initial.viewport, editor, initial.nativeStatus === 'busy')?.compactPhase) {
    throw new Error(t('native.compactingQueueOnly'));
  }
  if (action.kind === 'withdrawQueue') {
    // Claude Code's Up in its empty box takes every editable queued message back into it, oldest first, one per line;
    // the reply goes on (2.1.332–2.1.345). A dialog takes Up for its own list, a `!` command stays queued, and while
    // /compact runs the records keep no text: none of them.
    if (parseTurnProgress(initial.viewport, editor, initial.nativeStatus === 'busy')?.compactPhase) throw new Error(t('native.withdrawCompacting'));
    if (editor?.queuedShell) throw new Error(t('native.withdrawShellQueued'));
    const dialogFree = (frame: TurnFrame) => frame.nativeStatus !== 'waiting' && classifySessionScreen(frame.viewport).status !== 'waiting' && !readRewind(frame.viewport);
    const pullable = (frame: TurnFrame) => { const current = turnComposer(frame.viewport);
      return running(frame) && dialogFree(frame) && queueHintShown(current) && !current!.queuedShell && !current!.recall; };
    // The queue went out meanwhile (the reply ended, or a tool call took it in): the box empty, its hint gone.
    const sent = (frame: TurnFrame) => { const current = turnComposer(frame.viewport); return !!current?.empty && !current.recall && !queueHintShown(current) && dialogFree(frame); };
    const queued = 'expected' in action ? action.expected : [];
    if (!pullable(initial)) {
      // Chosen from a frame that still showed the queue (the records still have it): it went out since.
      if (queued.length && sent(initial)) return { alreadySent: true };
      throw changed();
    }
    /** Empty the box with Ctrl+U (never Ctrl+C or Esc: either stops the reply) from its end, where Up leaves the cursor:
     * one a row, one a line break (the rows of a box scrolled past its start from "↑ N more"), two to spare (more do
     * nothing), in rounds until it reads empty. False when it does not. */
    const eraseBox = async (from: TurnFrame) => {
      let frame = from;
      for (let round = 0; round < 4; round++) {
        const current = turnComposer(frame.viewport);
        if (!current || current.empty && !current.recall) return !!current;
        const rows = current.text.split('\n');
        const count = Math.min(MAX_ERASE_BATCH, rows.filter(row => row.trim()).length + rows.length - 1 + 2 * hiddenRows(frame.viewport, current.top) + 2);
        const holds = (f: TurnFrame) => { const next = turnComposer(f.viewport);
          return !!next && !next.empty && next.text === current.text && !!next.recall === !!current.recall && dialogFree(f); };
        try {
          const observed = await press('erase', true, holds, 60, count);
          frame = await waitFor(f => { const next = turnComposer(f.viewport); return !next || next.empty || next.text !== current.text; }, observed);
        } catch { return false; }
      }
      const left = turnComposer(frame.viewport);
      return !!left?.empty && !left.recall;
    };
    let observed: TurnFrame | void, gone = false;
    // One target command: the box as read (the hint in it), Up, a moment, the frame. Refused unsent, Up is tried again
    // on a fresh read that still allows it; one showing the queue gone answers at once.
    try {
      observed = await sendGuarded(() => driver.keyForTurn('pull', true, 150), async () => {
        const frame = await waitFor(f => pullable(f) || sent(f));
        if (!pullable(frame)) { gone = true; throw changed(); }
      });
    } catch (error) {
      if (keysNotSent(error) && (gone || sent(await inspect()))) return { alreadySent: true };
      throw error;
    }
    // Claude Code repaints a moment after it took the queue: the hint still shown let Up through after the reply
    // ended and the queue went out (2.1.332, 10–20 ms). Up then recalls the last prompt sent, "History N/N" in the border.
    let frame: TurnFrame;
    try { frame = await waitFor(f => { const current = turnComposer(f.viewport); return !!current && (!!current.recall || !current.empty); }, observed); }
    catch (error) {
      if (error instanceof NotYetConfirmed && sent(await inspect())) return { alreadySent: true };
      throw error;
    }
    // A capture can catch a repaint half done: the box is read once more and must say the same.
    let box = turnComposer(frame.viewport)!;
    for (let read = 0; ; read++) {
      await delay(80);
      frame = await inspect();
      const again = turnComposer(frame.viewport);
      if (again && again.text === box.text && !!again.recall === !!box.recall && !again.empty) break;
      if (read === 4 || !again || again.empty && !again.recall) throw new NotYetConfirmed();
      box = again;
    }
    if (box.recall) { await eraseBox(frame); return { alreadySent: true }; }
    const texts = takenBack(box, queued);
    const read = texts ? undefined : screenText(box, paneColumns(frame.viewport, box.top));
    // Neither the records nor the screen give the text: it stays in Claude Code's box rather than be lost.
    if (!texts && read === undefined) throw new Error(t('native.withdrawUnverified'));
    // Should Ctrl+U not empty it (a dialog came up meanwhile), what is left stays a draft there: Claude Code never sends
    // one by itself, and the chat shows its box occupied.
    await eraseBox(frame);
    return { withdrawn: texts ? texts.map(queuedText).join('\n') : read };
  }
  if (action.kind === 'flushQueue') {
    const flushable = (frame: TurnFrame) => { const current = turnComposer(frame.viewport); return running(frame) && !!current?.empty && current.queued.length > 0; };
    if (!flushable(initial)) throw changed();
    await press('steer', true, flushable);
    return;
  }
  if (action.kind === 'command') {
    // `/goal …` (goalCommand): Claude Code runs it at once while it replies; it is never queued.
    // A condition of several lines is typed, its first line pasted (inputSteps): never collapsed.
    // The reply may end before the first key: Claude Code then rewrites its session record, which
    // refuses that key unsent, and the idle box runs the command all the same (the matrix's
    // multiline-reply-goal on a slow CI runner used to fail with "state record changed").
    const text = action.text;
    if (!validText(text) || !goalCommand(text)) throw new Error(t('native.enterValidMessage'));
    const idle = (frame: TurnFrame) => { const current = turnComposer(frame.viewport);
      return !!current && !current.running && frame.nativeStatus !== 'waiting' && classifySessionScreen(frame.viewport).status !== 'waiting' && !readRewind(frame.viewport); };
    const empty = (frame: TurnFrame) => turnComposer(frame.viewport)?.empty === true && (running(frame) || idle(frame));
    if (!empty(initial)) throw changed();
    await paste(text, true, empty);
    // The reply may end meanwhile: Enter runs the command in an idle input box all the same.
    const typed = (frame: TurnFrame) => { const actual = turnComposer(frame.viewport);
      return !!actual && !actual.empty && sameDraft(actual.text, text) && frame.nativeStatus !== 'waiting' && classifySessionScreen(frame.viewport).status !== 'waiting'; };
    await waitFor(typed);
    await press('submit', true, typed);
    return;
  }
  if (action.kind === 'queue' || action.kind === 'steer' || action.kind === 'sendRestored') {
    const restored = action.kind === 'sendRestored';
    const text = action.text;
    if (!validText(text)) throw new Error(t('native.enterValidMessage'));
    if (!restored && /^[!/]/.test(text.trimStart())) throw new Error(t('native.plainMessagesOnly'));
    // A put-back prompt is sent from an idle box; Claude Code may stay busy meanwhile with
    // background subagents, so its status alone is not enough to refuse.
    const idleBox = (frame: TurnFrame) => { const current = turnComposer(frame.viewport);
      return !!current && !current.running && frame.nativeStatus !== 'waiting' && classifySessionScreen(frame.viewport).status !== 'waiting' && !readRewind(frame.viewport); };
    const holds = (frame: TurnFrame, value: string) => boxHolds(turnComposer(frame.viewport), value);
    if (restored ? !idleBox(initial) || !editor || editor.empty || !boxHolds(editor, action.original)
      : !running(initial) || !editor?.empty) throw changed();
    const original = restored ? action.original : '';
    // Sent as Claude Code put it back: Enter alone (a tall box shows only part of it anyway).
    const unchanged = restored && text === original;
    if (restored && !unchanged) {
      await press('clear', true, frame => idleBox(frame) && holds(frame, original));
      // A `!` command put back stays in bash mode once cleared: Esc in the empty box leaves it.
      const shellLeft = (frame: TurnFrame) => { const current = turnComposer(frame.viewport); return idleBox(frame) && !!current?.shell && current.text === '!'; };
      const cleared = await waitFor(frame => idleBox(frame) && turnComposer(frame.viewport)?.empty === true || shellLeft(frame));
      if (shellLeft(cleared)) await press('cancel', true, shellLeft);
      await waitFor(frame => idleBox(frame) && turnComposer(frame.viewport)?.empty === true);
    }
    if (!unchanged) {
      await paste(text, true, frame => turnComposer(frame.viewport)?.empty === true && (restored ? idleBox(frame) : running(frame)));
      await waitFor(frame => holds(frame, text) && (restored ? idleBox(frame) : running(frame)));
    }
    const submitted = (frame: TurnFrame) => holds(frame, text) && (restored ? idleBox(frame) : running(frame));
    await press(restored ? 'submit' : action.kind === 'queue' ? 'queue' : 'steer', true, submitted);
    return;
  }
  if (!('signature' in action)) throw changed();
  let menu = readRewind(initial.viewport);
  // Closing does not depend on what the list shows: Claude Code redraws it after "Never mind" (the focused row's
  // code changes come a moment later), and a close clicked on the earlier frame was refused and left the menu open.
  if (action.kind === 'cancelRewind' && menu) { await press('cancel', undefined, onMenu(menu)); return; }
  if (!menu || menu.signature !== action.signature) throw changed();
  if (action.kind === 'previous' || action.kind === 'next') {
    if (menu.stage !== 'checkpoint') throw changed();
    await press(action.kind === 'previous' ? 'up' : 'down', undefined, onMenu(menu));
    return;
  }
  if (action.kind === 'restore') {
    if (menu.stage !== 'confirm') throw changed();
    const choice = action.choice ?? 'Restore conversation';
    let chosen: RewindMenu;
    try { chosen = await pickChoice(menu, choice, action.context); }
    catch (error) { throw await closeOpenedMenu(error); }
    const message = chosen.message;
    assertCurrent?.();
    const observed = await press('accept', undefined, onMenu(chosen), true);
    // "Never mind" goes back to the list; a summary closes the menu at once and asks the model,
    // putting a "from here" prompt back into the box only when done (the controller waits for it).
    if (choice === 'Never mind') { await waitFor(f => readRewind(f.viewport)?.stage === 'checkpoint', observed); return { message, choice }; }
    if (choice.startsWith('Summarize')) { await waitFor(f => !readRewind(f.viewport), observed); return { message, choice }; }
    const restored = observed && turnComposer(observed.viewport)?.empty === false ? observed : undefined;
    const frame = await waitFor(f => !readRewind(f.viewport) && !!turnComposer(f.viewport), restored);
    const draft = turnComposer(frame.viewport)!;
    return { restoredDraft: !draft.empty ? draft.text : undefined, ...(draft.partial && { partial: true }), message, choice };
  }
  if (action.kind !== 'checkpoint') throw changed();
  if (menu.stage !== 'checkpoint') throw changed();
  const index = action.index;
  if (index === undefined || !Number.isInteger(index) || !menu.rows[index] || menu.rows[index].label === '(current)') throw changed();
  // Without a transcript target, an unchanged list and offsets are required before using a visible index.
  const layout = (candidate: RewindMenu) => JSON.stringify([candidate.rows.map(row => row.label), candidate.message, candidate.before, candidate.after]);
  const original = layout(menu);
  try {
    menu = await moveTo(menu, index, candidate => {
      if (layout(candidate) !== original) throw new Error(t('native.listScrolled'));
      return candidate.focused;
    });
  } catch (error) { throw await closeOpenedMenu(error); }
  assertCurrent?.();
  const observed = await press('accept', undefined, onMenu(menu), true);
  await waitFor(f => readRewind(f.viewport)?.stage === 'confirm', observed);
  return;
}

