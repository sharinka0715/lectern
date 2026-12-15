import { t } from '../shared/i18n';
import { parseCodexScreen } from './screen';
import { CodexKeyNotSent } from './dialog-keys';

/**
 * Codex CLI's Plan mode (its collaboration mode) from Lectern's mode badge: Shift+Tab in the box cycles Default and Plan
 * (the hint row then ends "Plan mode (shift+tab to cycle)"), with or without a draft; while a reply runs Codex ignores
 * it, so Lectern sends it only with the box shown, no turn, dialog, panel or completion list (sandbox, 0.177.3;
 * `/plan` enters it too, but would be typed into the box). The key is bound to the box's rows as read, in one target
 * command that waits there for the screen to change; the mode is confirmed by the hint row, never pressed twice.
 */
export interface CodexPlanModeDriver {
  capture(): Promise<string>;
  key(frame: string, span: { top: number; footer: number }, keys: string[]): Promise<string>;
}
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Plan mode on or off; nothing when it already is. A screen still showing a turn Lectern read as ended (its end reaches
 * the rollout first on a loaded machine: macOS CI) is read again for `settleMs` before it refuses. */
export async function setCodexPlanMode(driver: CodexPlanModeDriver, on: boolean, effectMs = 3000, settleMs = 5000): Promise<void> {
  let frame = '';
  for (let attempt = 0; ; attempt++) {
    frame = await driver.capture();
    for (const end = Date.now() + settleMs; parseCodexScreen(frame).busy && Date.now() < end;) { await delay(100); frame = await driver.capture(); }
    const screen = parseCodexScreen(frame), box = screen.composer;
    if (!box || screen.busy || screen.dialog || screen.panel || screen.view || box.popup || box.shell) throw new Error(t('codexDialogs.planModeIdleOnly'));
    if (!!screen.hints?.planMode === on) return;
    try { frame = await driver.key(frame, { top: box.span.top, footer: box.span.bottom }, ['BTab']); break; }
    catch (error) {
      if (!(error instanceof CodexKeyNotSent) || attempt >= 2) throw error instanceof CodexKeyNotSent ? new Error(t('codex.dialogChanged')) : error;
      await delay(100);
    }
  }
  for (const end = Date.now() + effectMs; ; await delay(80), frame = await driver.capture()) {
    const screen = parseCodexScreen(frame);
    if (screen.hints && screen.hints.planMode === on) return;
    if (Date.now() > end) throw new Error(t('codexDialogs.planModeUnconfirmed'));
  }
}
