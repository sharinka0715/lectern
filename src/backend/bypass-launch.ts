// Resuming or starting a new chat with full access: Claude Code started with --dangerously-skip-permissions.
// Measured on 2.1.300–2.1.337 (scripts/cc-matrix/probe-bypass.mjs), the same in each:
// - As root it refuses at once (unless IS_SANDBOX=1 is set): one line on the screen, then it exits; its
//   exit may clear that line before it is read (the matrix saw only tmux's "Pane is dead" now and then),
//   so the user and the pane's IS_SANDBOX, read on the target, tell it too.
// - The first time on a machine it asks for consent before anything else (core/trust-screen.ts,
//   parseBypassConsent): "No, exit" or Esc ends it; "Yes, I accept" writes skipDangerousModePermissionPrompt
//   to the user's settings, and later starts do not ask. A new conversation in a folder not trusted yet shows no
//   folder trust dialog at all, before or after the consent (2.1.346: the mode stands for that trust).
// - permissions.disableBypassPermissionsMode ("disable", in any settings) starts it in the next mode it
//   would take (Lectern's default: auto), saying "Bypass permissions mode was disabled by settings".
// - In the mode, a few commands still ask (an rm whose target is a command's output), with a line
//   saying it denies the request by itself in about two minutes: a permission card as usual.
import { stripTerminalEscapes } from '../core/screen';
import { parseExecutionMode, type ExecutionMode } from '../core/session-telemetry';
import { t } from '../shared/i18n';

export const BYPASS_FLAG = '--dangerously-skip-permissions';
const ROOT_REFUSAL = '--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons';
export const BYPASS_DISABLED_NOTICE = 'Bypass permissions mode was disabled by settings';

const shown = (screen: string) => stripTerminalEscapes(screen).split('\n').map(line => line.trim()).filter(Boolean);

/** Why Claude Code exited at once when started with full access: from what it left on the screen, or
 * `root` (run as root without IS_SANDBOX=1, which Claude Code always refuses). `created`: a new chat's start
 * (nothing started), not a resume. */
export function bypassRefusal(screen: string, root = false, created = false) {
  const lines = shown(screen).filter(line => !/^Pane is dead\b/u.test(line));
  if (root || lines.some(line => line.includes(ROOT_REFUSAL))) return t(created ? 'backend.bypassRootNew' : 'backend.bypassRoot');
  return t(created ? 'backend.bypassExitedNew' : 'backend.bypassExited', { detail: lines.slice(-3).join(' ').slice(0, 300) }).trimEnd();
}

/** Once its footer shows a mode: `started` with full access, else the mode it took and why (Claude
 * Code's notice, when it gave one). Undefined while no mode shows yet. */
export function bypassStartMode(screen: string): { started: true } | { started: false; mode: ExecutionMode; notice?: string } | undefined {
  const mode = parseExecutionMode(screen)?.mode;
  if (!mode) return;
  if (mode === 'bypassPermissions') return { started: true };
  return { started: false, mode, ...(shown(screen).some(line => line.endsWith(BYPASS_DISABLED_NOTICE)) && { notice: BYPASS_DISABLED_NOTICE }) };
}
