import { t, type MessageKey } from './i18n';
import type { CompletionItem } from './types';
import { builtin, rankCommands } from './completion-commands';
import { goalClearArguments, slashCommandName, type CommandPolicy, type RoutedCommand } from './native-commands';

// Antigravity CLI's own slash commands (its `/` menu, agy 1.5.27). Unlike Claude Code, agy runs a name it does not
// know as the closest one in its menu (`/automation hi` went out as `/agy-customizations hi`), so a name that is
// neither one of these nor one of the machine's own skills is never typed (`installed`: checked against them).

/** agy built-ins Lectern answers with its own controls (/rewind's alias is /undo, /fork's is /branch). */
const ROUTED: Record<string, RoutedCommand> = { model: 'model', effort: 'effort', rewind: 'rewind', undo: 'rewind', fork: 'fork', branch: 'fork', btw: 'btw' };
/** agy built-ins that open a panel of agy's own (/codesearch's results too), change how Lectern reads the terminal
 * (/statusline, /thinking) or set the terminal's own window title (/title), use the microphone or the clipboard, or
 * leave the CLI: they stay in the terminal. */
const TERMINAL_ONLY = new Set(`add-dir agents artifact changelog config settings context copy credits diff exit quit feedback help hooks
keybindings logout mcp open permissions plugin projects record remote-control resume switch skills statusline tasks theme usage quota voice
codesearch cs thinking title credentials creds`.split(/\s+/));
/** agy built-ins typed as they are: each starts a turn (/plan, /grill-me, /learn, /schedule, /browser), or prints a
 * receipt Lectern follows (/compact, /clear and its alias /new, /rename). `/goal` has rules of its own (below). */
const SENDABLE = new Set('compact clear new rename plan grill-me learn schedule browser'.split(' '));
/** The skills agy ships that its `/` menu offers (the others it ships, such as automation, it leaves out there). */
const BUILTIN_SKILLS = new Set('agy-customizations antigravity-guide run-workflow swarm'.split(' '));

/**
 * What sending this text means in an agy conversation. `/goal` with a condition starts a goal; agy has no
 * `/goal clear` (it would become a goal named "clear"), and the bare command shows Lectern's goal pill.
 * Any other name is `installed` only when it is one of the machine's skills (the main process checks).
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
  if (SENDABLE.has(key) || BUILTIN_SKILLS.has(key)) return { kind: 'send', name };
  return { kind: 'installed', name };
}

// The `/` list in an agy conversation: like Claude Code's, only what the chat box can use, then the machine's skills.
const frequent = builtin('compact model effort rewind fork btw goal plan'), rest = builtin('rename clear grill-me learn schedule browser ' +
  [...BUILTIN_SKILLS].join(' '));
/** What an agy built-in does, shown beside it where its name alone says too little. */
export const agyCommandNotes: Partial<Record<string, MessageKey>> = { goal: 'agy.goalNote', btw: 'agy.btwNote', plan: 'agy.planNote',
  'grill-me': 'agy.grillMeNote', learn: 'agy.learnNote', schedule: 'agy.scheduleNote', browser: 'agy.browserNote', clear: 'agy.clearNote' };
/** agy's commands for the typed prefix: its built-ins and `skills` (the machine's own, readAgySkills). */
export function agyMatchingCommands(prefix: string, skills: CompletionItem[] = []): CompletionItem[] {
  return rankCommands(prefix, [...frequent, ...skills, ...rest]);
}
/** The machine's own skills from `agy -p /skills --output-format json` run in the folder: agy's built-in ones are left
 * out (the menu offers only some, BUILTIN_SKILLS), as are names agy's `/` menu could not hold. Personal ones are under
 * `home` (~/.gemini, ~/.agents), a plugin's are named `<plugin>:<skill>`, the rest are the folder's or its repository's. */
export function agySkillItems(output: string, home: string): CompletionItem[] {
  let json: unknown;
  const text = output.trim();
  try { json = JSON.parse(text.startsWith('{') ? text : text.split('\n').filter(line => line.startsWith('{')).at(-1) ?? ''); }
  catch { throw new Error(t('agy.skillsUnreadable')); }
  const skills = (json as { command?: { name?: string; data?: { skills?: unknown } } } | null)?.command;
  if (skills?.name !== 'skills' || !Array.isArray(skills.data?.skills)) throw new Error(t('agy.skillsUnreadable'));
  const personal = ['.gemini', '.agents'].map(dir => `${home.replace(/\/+$/u, '')}/${dir}/`);
  return skills.data.skills.flatMap(entry => {
    const skill = entry && typeof entry === 'object' ? entry as { name?: unknown; path?: unknown; builtin?: unknown } : {};
    if (skill.builtin === true || typeof skill.name !== 'string' || !/^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.:-]{0,199}$/u.test(skill.name)) return [];
    const path = typeof skill.path === 'string' ? skill.path : '';
    const source = skill.name.includes(':') ? 'plugin' : home.startsWith('/') && personal.some(dir => path.startsWith(dir)) ? 'user' : 'project';
    return [{ value: skill.name, kind: 'command' as const, source }];
  });
}
