import { QuestionInputUnconfirmed } from '../backend/native-question-actions';
import type { NativeQuestionScreen } from '../shared/native-question';
import { isQuestionText, type QuestionAction } from '../shared/question-action';
import { t } from '../shared/i18n';
import { parseCodexScreen } from './screen';
import type { CodexDialog } from './dialogs';
import { CodexKeyNotSent, KEY_EFFECT_MS, type CodexDialogDriver } from './dialog-keys';
import { codexQuestionPage, codexQuestionScreen, sameQuestionScreen, type CodexQuestionMemo } from './questions';
import { LARGE_PASTE } from './send';

/**
 * A click on Codex CLI's question card as keys in Codex (questions.ts has the dialog's keys), as Claude Code's and
 * Antigravity CLI's cards do: the pane and screen read once, then each key in one target command that checks the pane
 * and the dialog's rows as last read, sends it, waits there until the screen changes and reads it back (one round trip
 * over SSH). Every arrow is checked to move the focus one row; Ctrl+N / Ctrl+P to move one question; Ctrl+U to have
 * emptied the notes, a paste to show in them; Enter, Backspace and Esc go once, their result known when the page or
 * dialog changed. Never a digit (it answers at once) nor a letter. A key whose effect stays unknown:
 * QuestionInputUnconfirmed (the card stays, unconfirmed, nothing is sent again).
 */
export interface CodexQuestionDriver extends CodexDialogDriver {
  /** Text pasted (bracketed) into the field, bound to rows `span` of `frame`; the screen after it. */
  paste(frame: string, span: CodexDialog['span'], text: string): Promise<string>;
  /** The memo of the question set (CodexBackend's, per pane), and what Lectern's keys just answered (undefined: cleared). */
  memo(): CodexQuestionMemo | undefined;
  remember(index: number, answer: { answer: string; notes?: string } | undefined): void;
}

const changed = () => new Error(t('codex.dialogChanged'));
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const squash = (text: string) => text.replace(/\s+/gu, '');
/** Whether Codex's notes/text field shows `expected`: whole, folded as a large paste, or its scrolled bottom tail. */
export function codexQuestionPasteShown(shown: string, expected: string): boolean {
  const chars = [...expected].length;
  if (chars > LARGE_PASTE) {
    const folded = /^\[Pasted Content (\d+) chars\](?: #\d+)?$/u.exec(shown.trim());
    if (folded?.[1] === String(chars)) return true;
  }
  const got = squash(shown), want = squash(expected);
  return got === want || (shown.includes('\n') && got.length > 0 && want.endsWith(got));
}
/** A page of the set: the question (or field) by its place and words, or the unanswered confirmation. */
const pageOf = (dialog: CodexDialog | undefined) => !dialog ? undefined : dialog.kind === 'unanswered' ? 'review'
  : codexQuestionPage(dialog) ? `${codexQuestionPage(dialog)!.index}|${dialog.question?.text ?? dialog.content.join('\n')}` : undefined;

export async function answerCodexQuestion(driver: CodexQuestionDriver, card: NativeQuestionScreen, action: QuestionAction, effectMs = KEY_EFFECT_MS): Promise<{ closed: boolean }> {
  let frame = await driver.observe();
  const first = parseCodexScreen(frame).dialog;
  if (!first || !sameQuestionScreen(codexQuestionScreen(first, driver.memo()), card)) throw changed();
  let dialog: CodexDialog = first;
  const page = codexQuestionPage(dialog), form = !!page?.form;
  let awaiting = false;
  const settle = async <T>(test: (screen: string) => T | undefined): Promise<T | undefined> => {
    for (const end = Date.now() + effectMs; ;) {
      const value = test(frame);
      if (value !== undefined || Date.now() >= end) return value;
      await delay(60);
      frame = await driver.capture();
    }
  };
  /** One key (or a paste) bound to the dialog as last read; refused, read again: the same page with the same focus takes it. */
  const press = async (send: { keys: string[] } | { text: string }) => {
    for (let attempt = 0; ; attempt++) {
      try {
        awaiting = true;
        frame = 'text' in send ? await driver.paste(frame, dialog!.span, send.text) : await driver.key(frame, dialog!.span, send.keys);
        return;
      } catch (error) {
        if (!(error instanceof CodexKeyNotSent)) throw error;
        awaiting = false;
        if (attempt >= 2) throw changed();
        const before = dialog!;
        frame = await driver.observe();
        const now = parseCodexScreen(frame).dialog;
        if (!now || pageOf(now) !== pageOf(before) || now.options.findIndex(option => option.focused) !== before.options.findIndex(option => option.focused)
          || now.input?.text !== before.input?.text) throw changed();
        dialog = now;
      }
    }
  };
  /** The dialog on screen while it is still this page; throws once another page or dialog took its place. */
  const samePage = (screen: string) => {
    const now = parseCodexScreen(screen).dialog;
    if (pageOf(now) !== pageOf(dialog)) throw changed();
    return now!;
  };
  /** After Enter or Esc: the dialog closed (the box is back, or Codex exited), or another page or dialog is up. */
  const leftPage = () => settle(screen => {
    if (!screen.trim()) return 'closed' as const;
    const parsed = parseCodexScreen(screen);
    if (parsed.dialog) return pageOf(parsed.dialog) === pageOf(dialog) ? undefined : 'next' as const;
    return parsed.composer || parsed.exited ? 'closed' as const : undefined;
  });
  const step = async (keys: string[], until: (now: CodexDialog) => boolean) => {
    await press({ keys });
    const moved = await settle(screen => { const now = samePage(screen); return until(now) ? now : undefined; });
    if (!moved) throw changed();
    dialog = moved; awaiting = false;
  };
  /** Arrows to choice `target` (its place in the dialog's rows), one row each, never wrapping round. */
  const moveTo = async (target: number) => {
    let focused = dialog!.options.findIndex(option => option.focused);
    // No choice (Backspace cleared it): the first arrow selects one.
    if (focused < 0) { await step(['Down'], now => now.options.some(option => option.focused)); focused = dialog!.options.findIndex(option => option.focused); }
    while (focused !== target) {
      const want = focused + (target > focused ? 1 : -1);
      await step([target > focused ? 'Down' : 'Up'], now => !!now.options[want]?.focused);
      focused = want;
    }
  };
  /** The notes take the keys: shown, and (with several questions) no ←/→ hint, which Codex offers only to the choices. */
  const notesFocused = (now: CodexDialog) => !!now.input && ((codexQuestionPage(now)?.total ?? 1) < 2 || !now.hints.some(hint => hint.key === '←/→'));
  const finish = async (keys: string[]) => {
    await press({ keys });
    const result = await leftPage();
    if (!result) throw new QuestionInputUnconfirmed();
    return { closed: result === 'closed' };
  };
  try {
    const row = 'number' in action ? card.options.find(option => option.number === action.number) : undefined;
    if ('number' in action && !row && card.input?.number !== action.number) throw changed();
    const at = row ? dialog.options.findIndex(option => option.label === row.label) : -1;
    if (card.kind === 'review') {
      // "Submit with unanswered questions?": Proceed submits; previous (and cancel) go back with Esc.
      if (action.kind === 'activate' && row?.kind === 'submit') {
        await moveTo(dialog.options.findIndex(option => /^Proceed\b/u.test(option.label)));
        return await finish(['Enter']);
      }
      if (action.kind === 'previous' || action.kind === 'cancel') {
        const back = await finish(['Escape']);
        if (action.kind === 'previous' || back.closed) return back;
        // Cancel: back on the question, Esc again interrupts the turn as it does there.
        const question = parseCodexScreen(frame).dialog;
        if (!question || !codexQuestionPage(question)) throw changed();
        dialog = question;
        return await finish(['Escape']);
      }
      throw new Error(t('codexDialogs.actionUnavailable'));
    }
    const index = page!.index, editing = !!card.input?.focused;
    const answerHere = () => {
      if (form) return;
      const focused = dialog!.options.find(option => option.focused);
      driver.remember(index, focused ? { answer: focused.label, ...(dialog!.input?.text && { notes: dialog!.input.text }) } : undefined);
    };
    switch (action.kind) {
      case 'activate': {
        // Enter in the field: the focused choice (or the form's text) with what is written there, then the next page.
        if (editing && action.number === card.input!.number) { answerHere(); return await finish(['Enter']); }
        if (row?.kind === 'submit') {
          // Several questions, some unanswered: to the last one; unanswered, its preselected choice cleared; Enter asks
          // to submit with the unanswered ones (the review page).
          while (codexQuestionPage(dialog)!.index < page!.total - 1) {
            const next: number = codexQuestionPage(dialog)!.index + 1;
            await press({ keys: ['C-n'] });
            const moved: CodexDialog | undefined = await settle(screen => { const now = parseCodexScreen(screen).dialog; return now && codexQuestionPage(now)?.index === next ? now : undefined; });
            if (!moved) throw new QuestionInputUnconfirmed();
            dialog = moved; awaiting = false;
          }
          const last = page!.total - 1;
          if (!driver.memo()?.answers[last] && dialog.options.some(option => option.focused)) {
            await step(['BSpace'], now => !now.options.some(option => option.focused));
            driver.remember(last, undefined);
          }
          return await finish(['Enter']);
        }
        if (editing) throw new Error(t('codexDialogs.actionUnavailable'));
        if (!row || at < 0) throw changed();
        if (row.kind === 'other') { await moveTo(at); if (!notesFocused(dialog)) await step(['Tab'], notesFocused); return { closed: false }; }
        await moveTo(at);
        answerHere();
        return await finish(['Enter']);
      }
      case 'focus': case 'amend': {
        if (!row || at < 0 || (editing && row.number !== card.input?.number)) throw new Error(t('codexDialogs.actionUnavailable'));
        if (form) return { closed: false };
        await moveTo(at);
        // Notes on it (amend; "None of the above" is answered by its notes): Tab opens them.
        if ((action.kind === 'amend' || row.kind === 'other') && !notesFocused(dialog)) await step(['Tab'], notesFocused);
        return { closed: false };
      }
      case 'text': {
        if (!editing || !isQuestionText(action.text)) throw new Error(t('codexDialogs.actionUnavailable'));
        if (dialog.input?.text) await step(['C-u'], now => !!now.input && !now.input.text);
        if (action.text) {
          await press({ text: action.text });
          const shown = await settle(screen => { const now = samePage(screen); return now.input && codexQuestionPasteShown(now.input.text, action.text) ? now : undefined; });
          if (!shown) throw new QuestionInputUnconfirmed();
          dialog = shown;
        }
        return { closed: false };
      }
      case 'next': case 'previous': {
        if (editing || page!.total < 2) throw new Error(t('codexDialogs.actionUnavailable'));
        const want = (index + (action.kind === 'next' ? 1 : page!.total - 1)) % page!.total;
        await press({ keys: [action.kind === 'next' ? 'C-n' : 'C-p'] });
        const moved = await settle(screen => { const now = parseCodexScreen(screen).dialog; return now && codexQuestionPage(now)?.index === want ? now : undefined; });
        if (!moved) throw new QuestionInputUnconfirmed();
        return { closed: false };
      }
      case 'cancel': {
        // In the notes Esc clears them and goes back to the choices; elsewhere it interrupts the turn (a form: cancels it).
        if (editing && !form && dialog.options.length) { await step(['Escape'], now => !now.input); return { closed: false }; }
        return await finish(['Escape']);
      }
    }
  } catch (error) {
    if (awaiting && !(error instanceof QuestionInputUnconfirmed)) throw new QuestionInputUnconfirmed(error);
    throw error;
  }
}
