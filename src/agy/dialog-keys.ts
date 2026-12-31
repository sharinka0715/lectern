import { PermissionInputUnconfirmed } from '../backend/native-permission-actions';
import { WRITE_IN_LIMIT, type NativePermissionScreen, type PermissionAction } from '../shared/native-permission';
import { t } from '../shared/i18n';
import { parseAgyScreen, sameDialog, writeInField, writeInQuestionTop, type AgyDialog } from './screen';

/**
 * Answering an Antigravity CLI dialog from its card (permission, question, folder trust) with one round trip a key
 * over SSH, as Claude Code's cards do (native-permission-actions.ts): the pane and screen read once, then each key in
 * one target command that checks the pane and the dialog's rows as last read, sends the key, waits there until the
 * screen changes and reads it back (AgyBackend.dialogKey). That frame is looked at first; only when it does not show
 * the key's effect yet is the screen read again. Every arrow is checked to have moved the focus one row; Enter (or Esc)
 * goes once, and its result is known when the dialog closed (the box back, or the pane gone) or another took its place.
 */
export interface AgyDialogDriver {
  /** The session's pane (checked: the expected one, agy running in it) and its screen, read in one command. */
  observe(): Promise<string>;
  /** The screen read again ('' when the pane is gone). */
  capture(): Promise<string>;
  /** One guarded key command, bound to rows `span` of `frame`: send-keys arguments or literal text. The screen after it;
   * DialogKeyNotSent when the guard refused (nothing sent). */
  key(frame: string, span: AgyDialog['span'], send: { keys: string[] } | { text: string }): Promise<string>;
}
/** The guard of a dialog key refused it: the pane or the dialog's rows were not those last read. Nothing was sent. */
export class DialogKeyNotSent extends Error {
  constructor() { super(t('agy.dialogChanged')); }
}
/** How long a key's effect is waited for once its own command did not show it. */
export const KEY_EFFECT_MS = 3000;
const changed = () => new Error(t('agy.dialogChanged'));
const squash = (text: string) => text.replace(/\s+/gu, '');
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** The write-in field's rows: from the question's first row (single-line or wrapped multi-line) to agy's "enter Submit" hint. */
export function writeInSpan(screen: string, question: string): AgyDialog['span'] | undefined {
  const rows = screen.replace(/\n$/, '').split('\n');
  const last = (test: (row: string) => boolean, from = rows.length - 1) => { for (let i = from; i >= 0; i--) if (test(rows[i])) return i; return -1; };
  const footer = last(row => /^\s*enter Submit\b/iu.test(row));
  const label = footer > 0 ? last(row => /^\s*Your answer:\s*$/u.test(row), footer - 1) : -1;
  if (label < 0 || footer <= label) return undefined;
  const top = writeInQuestionTop(rows, label, question);
  return top >= 0 && top < label ? { top, footer } : undefined;
}

/** Whether agy's 3-row "Your answer:" textarea shows `expected`: whole, or its scrolled bottom tail when > 3 rows. */
export function writeInMatches(shown: string | undefined, expected: string): boolean {
  if (shown === undefined) return false;
  const got = squash(shown), want = squash(expected);
  return got === want || (shown.includes('\n') && got.length > 0 && want.endsWith(got));
}

export interface AgyDialogAnswer { closed: boolean; question: string; choice?: string }
/** Answer the dialog `card` shows: the arrows to the chosen row (each checked), then Enter; a written-in answer typed into
 * the field Enter opened and checked there before its Enter; Esc to cancel. `closed`: the dialog went (the input box is
 * back, or agy exited), not replaced by its next question. A key whose result stays unknown: PermissionInputUnconfirmed. */
export async function answerAgyDialog(driver: AgyDialogDriver, card: NativePermissionScreen, action: PermissionAction, effectMs = KEY_EFFECT_MS): Promise<AgyDialogAnswer> {
  let frame = await driver.observe();
  let dialog = parseAgyScreen(frame).dialog;
  if (!dialog || !sameDialog(dialog, card)) throw changed();
  const question = dialog.question;
  let target = -1;
  if (action.kind === 'cancel') { if (!/\besc\b/iu.test(dialog.footer)) throw new Error(t('native.permissionOptionUnavailable')); }
  else {
    target = dialog.options.findIndex((option, index) => (option.number ?? index + 1) === action.number);
    const writeIn = target >= 0 && /^Write-in\b/u.test(dialog.options[target].label);
    if (target < 0 || writeIn !== (action.kind === 'write')) throw changed();
    // eslint-disable-next-line no-control-regex
    if (action.kind === 'write' && (!action.text.trim() || action.text.length > WRITE_IN_LIMIT || /[\x00-\x1f\x7f]/u.test(action.text)))
      throw new Error(t('agy.writeInInvalid'));
  }
  // A key went out whose effect is not seen yet: an error from here on leaves the result unknown.
  let awaiting = false;
  /** Until `test` takes the screen: the frame the key's own command read, then fresh reads. */
  const settle = async <T>(test: (screen: string) => T | undefined): Promise<T | undefined> => {
    for (const end = Date.now() + effectMs; ;) {
      const value = test(frame);
      if (value !== undefined || Date.now() >= end) return value;
      await delay(60);
      frame = await driver.capture();
    }
  };
  /** A key bound to the dialog as last read. Refused (nothing sent): read again; the same dialog with the same focus
   * takes it again (twice at most). */
  const press = async (send: { keys: string[] } | { text: string }, span: AgyDialog['span'], retry = true) => {
    for (let attempt = 0; ; attempt++) {
      try {
        awaiting = true;
        frame = await driver.key(frame, span, send);
        return;
      } catch (error) {
        if (!(error instanceof DialogKeyNotSent)) throw error;
        awaiting = false;
        if (attempt >= 2 || !retry || !dialog) throw changed();
        const focus = dialog.options.findIndex(option => option.focused);
        frame = await driver.observe();
        const now = parseAgyScreen(frame).dialog;
        if (!now || !sameDialog(now, card) || now.options.findIndex(option => option.focused) !== focus) throw changed();
        dialog = now;
        span = now.span;
      }
    }
  };
  /** What Enter or Esc did: the dialog closed (the box back, or the pane gone), another one took its place, or nothing yet. */
  const outcome = () => settle(screen => {
    if (!screen.trim()) return 'closed' as const;
    const parsed = parseAgyScreen(screen);
    if (parsed.dialog) return sameDialog(parsed.dialog, card) ? undefined : 'next' as const;
    return parsed.composer ? 'closed' as const : undefined;
  });
  /** Exit an already-open "Your answer:" field with Esc (which clears its draft and returns to the options list). */
  const leaveWriteIn = async (): Promise<'closed' | 'next' | undefined> => {
    await press({ keys: ['Escape'] }, dialog!.span);
    const back = await settle(screen => {
      if (!screen.trim()) return 'closed' as const;
      const parsed = parseAgyScreen(screen);
      if (parsed.dialog) {
        if (!sameDialog(parsed.dialog, card)) return 'next' as const;
        return parsed.dialog.writeInOpen ? undefined : parsed.dialog;
      }
      return parsed.composer ? 'closed' as const : undefined;
    });
    if (!back) throw new PermissionInputUnconfirmed();
    awaiting = false;
    if (back === 'closed' || back === 'next') return back;
    dialog = back;
    return undefined;
  };
  try {
    if (action.kind === 'cancel') {
      if (dialog.writeInOpen) {
        const left = await leaveWriteIn();
        if (left) return { closed: left === 'closed', question };
      }
      await press({ keys: ['Escape'] }, dialog.span);
      const result = await outcome();
      if (!result) throw new PermissionInputUnconfirmed();
      return { closed: result === 'closed', question };
    }
    const alreadyReadyWriteIn = action.kind === 'write' && !!dialog.writeInOpen && dialog.options[target]?.focused && writeInField(frame) === '';
    if (dialog.writeInOpen && !alreadyReadyWriteIn) {
      const left = await leaveWriteIn();
      if (left) throw changed();
    }
    const choice = dialog.options[target].label;
    if (!alreadyReadyWriteIn) {
      let focused = dialog.options.findIndex(option => option.focused);
      while (focused !== target) {
        const want = focused + (target > focused ? 1 : -1);
        await press({ keys: [target > focused ? 'Down' : 'Up'] }, dialog.span);
        const moved = await settle(screen => {
          const now = parseAgyScreen(screen).dialog;
          if (!now || !sameDialog(now, card)) throw changed();
          return now.options[want].focused ? now : undefined;
        });
        if (!moved) throw changed();
        dialog = moved;
        focused = want;
        awaiting = false;
      }
      await press({ keys: ['Enter'] }, dialog.span);
    }
    if (action.kind === 'write') {
      // agy opens its "Your answer:" field: the answer is typed, seen there, then submitted.
      const field = () => writeInSpan(frame, question);
      if (!alreadyReadyWriteIn && await settle(screen => writeInField(screen) === '' && field() ? true : undefined) === undefined) throw new Error(t('agy.writeInUnconfirmed'));
      const openSpan = field();
      if (!openSpan) throw new Error(t('agy.writeInUnconfirmed'));
      awaiting = false;
      await press({ text: action.text }, openSpan, false);
      if (await settle(screen => writeInMatches(writeInField(screen), action.text) && field() ? true : undefined) === undefined)
        throw new Error(t('agy.writeInUnconfirmed'));
      await press({ keys: ['Enter'] }, field()!, false);
    }
    const result = await outcome();
    if (!result) throw new PermissionInputUnconfirmed();
    return { closed: result === 'closed', question, choice };
  } catch (error) {
    if (awaiting && !(error instanceof PermissionInputUnconfirmed)) throw new PermissionInputUnconfirmed(error);
    throw error;
  }
}
