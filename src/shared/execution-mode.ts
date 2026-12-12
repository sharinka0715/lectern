import { t, type MessageKey } from './i18n';

/** Claude Code's permission modes as the footer names them, each with its name for the user (`readOnly`: Codex CLI's). */
export const executionModeLabels = {
  auto: 'core.modeAuto', acceptEdits: 'core.modeAcceptEdits', plan: 'core.modePlan',
  bypassPermissions: 'core.modeBypass', dontAsk: 'core.modeDontAsk', default: 'core.modeManual', readOnly: 'core.modeReadOnly',
} as const satisfies Record<string, MessageKey>;

/** The name of a permission mode in the user's language; undefined for one Lectern does not know. */
export function executionModeLabel(mode: string | undefined) {
  return mode && Object.hasOwn(executionModeLabels, mode) ? t(executionModeLabels[mode as keyof typeof executionModeLabels]) : undefined;
}
