import { PermissionInputUnconfirmed } from '../backend/native-permission-actions';
import { WRITE_IN_LIMIT, type NativePermissionScreen, type PermissionAction } from '../shared/native-permission';
import { t } from '../shared/i18n';
import { parseCodexScreen } from './screen';
import { codexDialogCard, codexPermissionScreen, isSubagentApproval, type CodexDialog } from './dialogs';

/**
 * Answering a Codex CLI dialog from its card (a tool's approval, folder trust, hooks review, a notice to choose) as
 * Antigravity CLI's are (agy/dialog-keys.ts): the pane and screen read once, then each key in one target command that
 * checks the pane and the dialog's rows as last read, sends it, waits there until the screen changes and reads it back
 * (CodexBackend.dialogKey). Each arrow is checked to move the focus one row (Codex's choices: "› 1. Yes, proceed (y)",
 * the focused one marked); Enter (or Esc to cancel, where the dialog's hints offer it) goes once, and its result is
 * known when the dialog closed (the box back, the pane gone) or another took its place. Never a digit or a letter key:
 * a digit picks and confirms at once in some dialogs, a letter in others, which a stale read could misplace.
 * The guidance written for "No, and tell Codex what to do differently" comes back to be sent as the next message.
 */
export interface CodexDialogDriver {
  /** The session's pane (checked: the expected one, Codex running in it) and its screen, read in one command. */
  observe(): Promise<string>;
  /** The screen read again ('' when the pane is gone). */
  capture(): Promise<string>;
  /** One guarded key command bound to rows `span` of `frame`; the screen after it. CodexKeyNotSent: refused, nothing sent. */
  key(frame: string, span: CodexDialog['span'], keys: string[]): Promise<string>;
}
/** A guarded key refused: the pane or the rows were not those last read. Nothing was sent. */
export class CodexKeyNotSent extends Error {
  constructor() { super(t('codex.dialogChanged')); }
}
export const KEY_EFFECT_MS = 3000;
const changed = () => new Error(t('codex.dialogChanged'));
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** The dialog on a screen is the card's: same title and choices (by their words). */
export const sameAsCard = (dialog: CodexDialog | undefined, card: NativePermissionScreen) => !!dialog && dialog.asks && codexDialogCard(dialog) === 'permission'
  && codexPermissionScreen(dialog).title === card.title
  && dialog.options.length === card.options.length && dialog.options.every((option, index) => option.label === card.options[index].label);

/** `guidance`: what the user wrote for "No, and tell Codex what to do differently", to send once Codex ended the turn.
 * `kind`: the dialog's (folder trust declined ends Codex: CodexBackend.answerPermission). `subagent`: approval belongs
 * to a subagent thread (declining skips the subagent's step while Main may keep running). */
export interface CodexDialogAnswer { closed: boolean; kind: CodexDialog['kind']; choice?: string; guidance?: string; subagent?: boolean }
/** Answer the dialog `card` shows: the arrows to the chosen row (each checked), then Enter; or Esc to cancel. `closed`:
 * the dialog went (the box is back, or Codex exited), not replaced by another. A key whose effect stays unknown:
 * PermissionInputUnconfirmed (the card stays, unconfirmed, and nothing is sent again). */
export async function answerCodexDialog(driver: CodexDialogDriver, card: NativePermissionScreen, action: PermissionAction, effectMs = KEY_EFFECT_MS): Promise<CodexDialogAnswer> {
  let frame = await driver.observe();
  let dialog = parseCodexScreen(frame).dialog;
  if (!dialog || !sameAsCard(dialog, card)) throw changed();
  const target = action.kind === 'cancel' ? -1 : card.options.findIndex(option => option.number === action.number);
  if (action.kind !== 'cancel' && target < 0) throw changed();
  // Written guidance only on "No, and tell Codex what to do differently": the backend sends it once the turn has ended.
  if (action.kind === 'write' && !card.options[target].writeIn) throw new Error(t('native.permissionOptionUnavailable'));
  // eslint-disable-next-line no-control-regex
  if (action.kind === 'write' && (!action.text.trim() || action.text.length > WRITE_IN_LIMIT || /[\x00-\x08\x0b-\x1f\x7f]/u.test(action.text)))
    throw new Error(t('codexDialogs.writeInInvalid'));
  if (action.kind === 'cancel' && !dialog.hints.some(hint => hint.key.split('/').includes('esc'))) throw new Error(t('native.permissionOptionUnavailable'));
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
  /** A key bound to the dialog as last read; refused, read again: the same dialog with the same focus takes it (twice more). */
  const press = async (keys: string[]) => {
    for (let attempt = 0; ; attempt++) {
      try { awaiting = true; frame = await driver.key(frame, dialog!.span, keys); return; }
      catch (error) {
        if (!(error instanceof CodexKeyNotSent)) throw error;
        awaiting = false;
        const focus = dialog!.options.findIndex(option => option.focused);
        if (attempt >= 2) throw changed();
        frame = await driver.observe();
        const now = parseCodexScreen(frame).dialog;
        if (!now || !sameAsCard(now, card) || now.options.findIndex(option => option.focused) !== focus) throw changed();
        dialog = now;
      }
    }
  };
  const outcome = () => settle(screen => {
    if (!screen.trim()) return 'closed' as const;
    const parsed = parseCodexScreen(screen);
    if (parsed.dialog) return sameAsCard(parsed.dialog, card) ? undefined : 'next' as const;
    // A full-screen view took its place: folder trust declined goes back to the Agent Command Center (sandbox, 0.177.4).
    return parsed.composer || parsed.exited || parsed.view ? 'closed' as const : undefined;
  });
  try {
    const subagent = isSubagentApproval(dialog);
    if (action.kind === 'cancel') {
      await press(['Escape']);
      const result = await outcome();
      if (!result) throw new PermissionInputUnconfirmed();
      return { closed: result === 'closed', kind: dialog.kind, ...(subagent && { subagent: true }) };
    }
    let focused = dialog.options.findIndex(option => option.focused);
    if (focused < 0) throw changed();
    while (focused !== target) {
      const want = focused + (target > focused ? 1 : -1);
      await press([target > focused ? 'Down' : 'Up']);
      const moved = await settle(screen => {
        const now = parseCodexScreen(screen).dialog;
        if (!now || !sameAsCard(now, card)) throw changed();
        return now.options[want]?.focused ? now : undefined;
      });
      if (!moved) throw changed();
      dialog = moved; focused = want; awaiting = false;
    }
    const choice = dialog.options[target].label;
    await press(['Enter']);
    const result = await outcome();
    if (!result) throw new PermissionInputUnconfirmed();
    return { closed: result === 'closed', kind: dialog.kind, choice, ...(subagent && { subagent: true }), ...(action.kind === 'write' && { guidance: action.text }) };
  } catch (error) {
    if (awaiting && !(error instanceof PermissionInputUnconfirmed)) throw new PermissionInputUnconfirmed(error);
    throw error;
  }
}

/** After "No, and tell Codex what to do differently": the turn's end waited for (Codex cancels the call and interrupts
 * the turn at once, its box then empty and idle; sandbox, 0.177.3), then the user's words sent as the next message.
 * For a subagent approval (`subagent`), declining skips only the subagent's step while Main may keep running: if Main
 * stays busy past `idleGraceMs` with an empty box, steer the guidance into Main instead of timing out. */
export async function sendGuidance(send: (mode: 'send' | 'steer') => Promise<void>, capture: () => Promise<string>, text: string, waitMs = 10_000, subagent = false): Promise<void> {
  const idleGraceMs = subagent ? Math.min(waitMs, 1200) : waitMs;
  let mode: 'send' | 'steer' = 'send';
  for (const end = Date.now() + waitMs, steerAfter = Date.now() + idleGraceMs; ;) {
    const screen = parseCodexScreen(await capture());
    if (screen.composer && !screen.busy && !screen.dialog) { mode = 'send'; break; }
    if (subagent && screen.composer?.empty && !screen.dialog && screen.busy && Date.now() >= steerAfter) { mode = 'steer'; break; }
    if (Date.now() > end) throw new Error(t('codexDialogs.guidanceNotSent', { reason: t('controller.nativeInputBusyWait'), text }));
    await delay(100);
  }
  try { await send(mode); }
  catch (error) { throw new Error(t('codexDialogs.guidanceNotSent', { reason: error instanceof Error ? error.message : String(error), text })); }
}

export interface CodexSubagentApprovalDriver extends CodexDialogDriver {
  paste(frame: string, span: { top: number; footer: number }, text: string): Promise<string>;
}
/** Open Codex's pending subagent approval dialog from `! Approval needed in …` (or an already-open `/subagents` picker)
 * so Lectern's normal approval card can show and answer it in chat. Returns `false` once the real approval dialog is up
 * (keeping the card area alive for the immediate poll), or `true` if the pending approval has already cleared. */
export async function openCodexSubagentApproval(driver: CodexSubagentApprovalDriver, action: PermissionAction, effectMs = KEY_EFFECT_MS): Promise<boolean> {
  if (action.kind !== 'choose' || action.number !== 1) throw new Error(t('native.permissionOptionUnavailable'));
  let frame = await driver.observe(), screen = parseCodexScreen(frame);
  if (screen.dialog?.asks) return false;
  const settle = async <T>(test: (s: ReturnType<typeof parseCodexScreen>) => T | undefined): Promise<T | undefined> => {
    for (const end = Date.now() + effectMs; ;) {
      const value = test(parseCodexScreen(frame));
      if (value !== undefined || Date.now() >= end) return value;
      await delay(60); frame = await driver.capture();
    }
  };
  const safeRun = async (fn: () => Promise<string>): Promise<string | 'asks'> => {
    try { return await fn(); }
    catch (error) {
      if (error instanceof CodexKeyNotSent && parseCodexScreen(await driver.capture()).dialog?.asks) return 'asks';
      throw error;
    }
  };
  if (screen.dialog?.title !== 'Subagents') {
    if (!screen.approvalsElsewhere?.length) throw changed();
    const box = screen.composer;
    if (!box || box.disabled || box.popup || box.shell) throw changed();
    if (!box.empty) throw new Error(t('codexDialogs.subagentApprovalDraftBlocked'));
    const pasted = await safeRun(() => driver.paste(frame, { top: box.span.top, footer: box.span.bottom }, '/subagents'));
    if (pasted === 'asks') return false;
    frame = pasted;
    const typed = await settle(s => s.dialog?.asks ? 'asks' as const : s.composer?.text.trim() === '/subagents' ? s.composer : undefined);
    if (typed === 'asks') return false;
    if (!typed) throw changed();
    const entered = await safeRun(() => driver.key(frame, { top: typed.span.top, footer: typed.span.bottom }, ['Enter']));
    if (entered === 'asks') return false;
    frame = entered;
    const opened = await settle(s => s.dialog?.asks ? 'asks' as const : s.dialog?.title === 'Subagents' ? s.dialog : undefined);
    if (opened === 'asks') return false;
    if (!opened) throw new PermissionInputUnconfirmed();
    screen = parseCodexScreen(frame);
  }
  let picker = screen.dialog;
  if (!picker || picker.title !== 'Subagents') throw changed();
  const target = picker.options.findIndex(option => /\(needs approval\)/u.test(option.label));
  if (target < 0) {
    await driver.key(frame, picker.span, ['Escape']).catch(() => undefined);
    return true;
  }
  let focused = picker.options.findIndex(option => option.focused);
  if (focused < 0) throw changed();
  while (focused !== target) {
    const want = focused + (target > focused ? 1 : -1);
    frame = await driver.key(frame, picker.span, [target > focused ? 'Down' : 'Up']);
    const moved = await settle(s => s.dialog?.asks ? 'asks' as const : s.dialog?.title === 'Subagents' && s.dialog.options[want]?.focused ? s.dialog : undefined);
    if (moved === 'asks') return false;
    if (!moved) throw changed();
    picker = moved; focused = want;
  }
  frame = await driver.key(frame, picker.span, ['Enter']);
  const result = await settle(s => s.dialog?.asks ? 'asks' as const : s.composer && !s.approvalsElsewhere?.length ? 'cleared' as const : undefined);
  if (!result) throw new PermissionInputUnconfirmed();
  return result === 'cleared';
}
