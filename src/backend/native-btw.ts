import { classifySessionScreen } from '../core/screen';
import { boxHolds, focusedTurnCommandDescription, readRewind, turnComposer } from '../core/turn-controls';
import { btwLines, btwScrollShift, readBtw, showsQuestion, type BtwPanel } from '../core/btw-screen';
import type { StyledRow } from '../core/screen-styles';
import type { BtwLine } from '../shared/btw';
import { t } from '../shared/i18n';
import { notRunError, sameDraft, sendGuarded, withdrawCommand, type TurnDriver } from './native-turn-controls';
import { keysNotSent } from './native-settings';

type Frame = Awaited<ReturnType<TurnDriver['frame']>>;
/** One step of a side question in Claude Code (btw.ts): `ask` types `/btw <question>`; `read` takes
 * the answer once shown (scrolling through a long one) and closes the panel; `close` closes it
 * (dropping an answer still coming); `fork` and `clear` reopen it on the newest exchange (a bare
 * `/btw`) and press f or x there. */
export type BtwStep = { kind: 'ask'; question: string; restored?: string } | { kind: 'read' | 'fork' | 'clear'; question: string } | { kind: 'close' };
/** `read`: the answer (`lines`), or none yet (`answering`), or the panel is gone (`gone`). */
export interface BtwStepResult { lines?: BtwLine[]; answering?: boolean; gone?: boolean }

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const changed = () => new Error(t('native.screenChanged'));
// Its completion's description: 2.1.300–2.1.321, then 2.1.326–2.1.332.
const btwDescription = /^(?:Ask a quick side question without interrupting the main conversation|Ask a side question without interrupting Claude)$/u;
/** Rows of the answer shown before a panel without scroll arrows (up to 2.1.321) is tried for more. */
const TALL_PANEL = 12;

export async function performBtwStep(driver: TurnDriver, pane: string, pid: number, step: BtwStep): Promise<BtwStepResult> {
  if (!driver.btwKey) throw new Error(t('backend.nativeScreenUnchecked'));
  const btwKey = driver.btwKey;
  const verify = (frame: Frame) => {
    if (frame.paneId !== pane || frame.panePid !== pid) throw new Error(t('native.terminalChanged'));
    return frame;
  };
  const inspect = async () => verify(await driver.frame());
  const waitFor = async (test: (frame: Frame) => boolean, observed?: Frame | void, schedule = [30, 60, 100, 160, 250, 400, 600]) => {
    if (observed && test(verify(observed))) return observed;
    for (const ms of schedule) {
      await delay(ms);
      const frame = await inspect();
      if (test(frame)) return frame;
    }
    throw new Error(t('native.commandUnconfirmed'));
  };
  const panelOf = (frame: Frame) => readBtw(frame.viewport);
  /** The panel as read, unchanged: a key in it goes only while it still shows that. */
  const onPanel = (panel: BtwPanel) => (frame: Frame) => {
    const now = panelOf(frame);
    return !!now && JSON.stringify([now.questions, now.selected, now.answering, now.rows.map(row => row.text)])
      === JSON.stringify([panel.questions, panel.selected, panel.answering, panel.rows.map(row => row.text)]);
  };
  const key = (name: Parameters<NonNullable<TurnDriver['btwKey']>>[0], still: (frame: Frame) => boolean, count = 1, footerOnly = false) =>
    sendGuarded(() => btwKey(name, count, footerOnly, 80), () => waitFor(still));
  // The input box is back, the panel gone.
  const closed = (frame: Frame) => !panelOf(frame) && !!turnComposer(frame.viewport);
  /** Free for a command: the input box empty, no dialog, menu or panel over it (the reply may run on). */
  const free = (frame: Frame) => { const editor = turnComposer(frame.viewport);
    return !!editor?.empty && frame.nativeStatus !== 'waiting' && classifySessionScreen(frame.viewport).status !== 'waiting' && !readRewind(frame.viewport) && !panelOf(frame); };

  if (step.kind === 'close') {
    const panel = panelOf(await inspect());
    if (!panel) return { gone: true };
    // While it answers only the hints hold still (the spinner turns).
    await key('close', panel.answering ? f => !!panelOf(f)?.answering : onPanel(panel), 1, panel.answering);
    await waitFor(closed);
    return {};
  }

  if (step.kind === 'read') {
    let frame = await inspect(), panel = panelOf(frame);
    if (!panel) return { gone: true };
    if (!showsQuestion(panel, step.question) || panel.selected !== panel.questions.length - 1) throw changed();
    if (panel.answering) return { answering: true };
    // If already scrolled down (e.g. a retry after a failed mid-scroll read), jump back to the top first.
    if (panel.up) {
      const topObserved = await key('home', onPanel(panel));
      frame = await waitFor(f => {
        const next = panelOf(f);
        return !!next && showsQuestion(next, step.question) && next.selected === next.questions.length - 1 && !next.up;
      }, topObserved ?? undefined, [60, 120, 250, 400]).catch(() => { throw changed(); });
      panel = panelOf(frame)!;
    }
    const rows: StyledRow[] = [...panel.rows], width = panel.width;
    // More below: the ↓ arrow (2.1.326+), or a tall panel of a version without arrows. Each Down
    // scrolls three rows; a step scrolls less than the rows shown, so two reads always overlap.
    const arrows = panel.indent < 4;
    let more = arrows ? panel.down : panel.rows.length >= TALL_PANEL;
    for (let page = 0; more && page < 400; page++) {
      const before = panel, texts = before.rows.map(row => row.text);
      // On a uniform/repetitive window, step 1 Down (3 rows) at a time to bound shift ambiguity.
      const uniform = texts.length > 0 && texts.every(row => row === texts[0]);
      const repetitive = texts.length >= 6 && new Set(texts).size <= 2;
      const presses = repetitive ? 1 : Math.max(1, Math.floor((before.rows.length - 3) / 3));
      const observed = await key('down', onPanel(before), presses);
      let shift = -1, next: BtwPanel | undefined, zeroOverlap = false;
      frame = await waitFor(f => {
        next = panelOf(f);
        if (!next || !showsQuestion(next, step.question) || next.selected !== next.questions.length - 1) throw changed();
        const afterTexts = next.rows.map(row => row.text);
        shift = btwScrollShift(texts, afterTexts, presses * 3, arrows && !next.down);
        // Tiny viewport (<=3 rows) where 1 Down scrolls 3 rows with no overlapping rows left.
        if (shift < 0 && presses === 1 && before.rows.length <= 3 && next.up && afterTexts.join('\n') !== texts.join('\n')) {
          zeroOverlap = true;
          return true;
        }
        // Completely uniform screen (e.g. >24 identical lines) scrolling past identical content while still not at bottom.
        if (shift === 0 && uniform && arrows && next.down && next.up) { shift = presses * 3; return true; }
        return shift > 0 || shift === 0 && !(arrows && next.down);
      }, observed ?? undefined, [60, 120, 250, 400]).catch(() => { throw changed(); });
      panel = next!;
      if (zeroOverlap) rows.push(...panel.rows);
      else if (shift < 0) throw changed();
      else if (shift > 0) rows.push(...panel.rows.slice(Math.max(0, before.rows.length - shift)));
      more = (zeroOverlap || shift > 0) && (arrows ? panel.down : true);
    }
    if (more) throw changed();
    await key('close', onPanel(panel));
    await waitFor(closed);
    return { lines: btwLines(rows, width) };
  }

  let initial = await inspect();
  // A prompt a stop or rewind put back into Claude Code's box, which Lectern's box no longer holds (the
  // question took its place there): it goes, as when another message is sent in its stead.
  if (step.kind === 'ask' && step.restored !== undefined && !free(initial)) {
    const holdsRestored = (frame: Frame) => { const editor = turnComposer(frame.viewport);
      return !!editor && !editor.running && boxHolds(editor, step.restored!) && frame.nativeStatus !== 'waiting' && !readRewind(frame.viewport) && !panelOf(frame); };
    if (!holdsRestored(initial)) throw changed();
    await sendGuarded(() => driver.keyForTurn('clear', true), () => waitFor(holdsRestored));
    initial = await waitFor(free);
  }
  if (!free(initial)) throw changed();
  const withdraw = (text: string) => withdrawCommand(driver, text, async () => (await inspect()).viewport);
  const typeCommand = async (text: string, typed: (frame: Frame) => boolean) => {
    await sendGuarded(() => driver.pasteForTurn(text, true), () => waitFor(free));
    try { await waitFor(typed); }
    catch { throw notRunError(text, await withdraw(text), false); }
    try { return await sendGuarded(() => driver.keyForTurn('submit', true, 150), () => waitFor(typed)); }
    catch (error) {
      if (!keysNotSent(error)) throw error;
      throw notRunError(text, await withdraw(text), true);
    }
  };
  const holds = (text: string) => (frame: Frame) => { const editor = turnComposer(frame.viewport);
    return !!editor && !editor.empty && sameDraft(editor.text, text) && frame.nativeStatus !== 'waiting' && classifySessionScreen(frame.viewport).status !== 'waiting'; };

  if (step.kind === 'ask') {
    const question = step.question.replace(/\s+/gu, ' ').trim();
    if (!question || question.length > 20000 || /[\x00-\x1f\x7f]/u.test(question)) throw new Error(t('native.enterValidMessage'));
    const text = `/btw ${question}`;
    const submitted = await typeCommand(text, holds(text));
    // Enter went: the panel opens on it at once.
    await waitFor(f => { const panel = panelOf(f); return !!panel && showsQuestion(panel, question) && panel.selected === panel.questions.length - 1; }, submitted ?? undefined)
      .catch(() => { throw new Error(t('native.btwNotOpened')); });
    return {};
  }

  // A bare /btw reopens the panel on the newest exchange (with none, Claude Code only prints its usage).
  const text = '/btw';
  const typed = (frame: Frame) => holds(text)(frame) && btwDescription.test(focusedTurnCommandDescription(frame.viewport, text) ?? '');
  const submitted = await typeCommand(text, typed);
  const want = step.kind === 'fork' ? 'fork' : 'clear';
  let opened: Frame;
  try { opened = await waitFor(f => { const panel = panelOf(f); return !!panel && !panel.answering && showsQuestion(panel, step.question) && panel.selected === panel.questions.length - 1; }, submitted ?? undefined); }
  catch {
    // Open on something else (a newer side question asked in the terminal): close it again, nothing pressed.
    const other = panelOf(await inspect());
    if (other) { await key('close', onPanel(other)); await waitFor(closed); }
    throw new Error(t('native.btwNotOpened'));
  }
  const panel = panelOf(opened)!;
  if (!panel.hints.includes(want)) {
    await key('close', onPanel(panel));
    await waitFor(closed);
    throw new Error(t(step.kind === 'fork' ? 'native.btwCannotFork' : 'native.btwNothingToClear'));
  }
  if (step.kind === 'fork') {
    // The panel closes and a background agent takes the question on.
    await key('fork', onPanel(panel));
    await waitFor(closed);
    return {};
  }
  await key('clear', onPanel(panel));
  const cleared = await waitFor(f => { const now = panelOf(f); return !!now && now.questions.length === 1 && now.earlier === 0; });
  await key('close', onPanel(panelOf(cleared)!));
  await waitFor(closed);
  return {};
}
