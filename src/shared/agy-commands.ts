import { t } from './i18n';
import { goalClearArguments, slashCommandName, type CommandPolicy, type RoutedCommand } from './native-commands';

/** agy built-ins Lectern answers with its own controls (agy 1.5.26: /rewind's alias is /undo, /fork's is /branch). */
const ROUTED: Record<string, RoutedCommand> = { model: 'model', effort: 'effort', rewind: 'rewind', undo: 'rewind', fork: 'fork', branch: 'fork', btw: 'btw' };
/** agy built-ins that open a panel of agy's own, change how Lectern reads the terminal (/statusline), use the
 * microphone or the clipboard, or leave the CLI: they stay in the terminal. */
const TERMINAL_ONLY = new Set(`add-dir agents artifact changelog config settings context copy credits diff exit quit feedback help hooks
keybindings logout mcp open permissions plugin projects record remote-control resume switch skills statusline tasks theme usage quota voice`.split(/\s+/));

/**
 * What sending this text means in an agy conversation. The rest of agy's commands print a receipt or start a
 * turn (/compact, /clear and /new, /rename, /plan, /grill-me, /learn, /swarm, …), and so do its skills.
 * `/goal` with a condition starts a goal; agy has no `/goal clear` (it would become a goal named "clear"),
 * and the bare command shows Lectern's goal pill.
 */
export function agyCommandPolicy(text: string): CommandPolicy {
  const name = slashCommandName(text);
  if (!name) return { kind: 'text' };
  const key = name.toLowerCase();
  if (key in ROUTED) return { kind: 'route', name, target: ROUTED[key] };
  if (key === 'goal') {
    const condition = text.trim().replace(/^\/goal/iu, '').trim();
    if (!condition) return { kind: 'route', name, target: 'goal' };
    if (goalClearArguments.test(condition)) return { kind: 'block', name, message: t('agy.goalNoClear') };
    return { kind: 'send', name };
  }
  if (TERMINAL_ONLY.has(key)) return { kind: 'block', name, message: t('agy.commandInTerminal', { name: `/${name}` }) };
  return { kind: 'send', name };
}
