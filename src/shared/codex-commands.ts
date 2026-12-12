import { t, type MessageKey } from './i18n';
import type { CompletionItem } from './types';
import { builtin, rankCommands } from './completion-commands';
import { slashCommandName, type CommandPolicy, type RoutedCommand } from './native-commands';

// Codex CLI's slash commands (0.177.3's SlashCommand enum, tui/src/slash_command.rs; research/tui.md §9) as Lectern's
// box treats them. Codex matches a name exactly (case and all; `/goooal` is `/goal`) and refuses any other one with
// "Unrecognized command '/x'" (it never runs a similar one, unlike Antigravity CLI): Lectern refuses it before sending.
// Skills are not slash commands in Codex: a prompt names one as `$name` (codexSkillItems). Text that only starts with a
// slash ("/tmp/x is a path") is a prompt: the backend pastes it after a space (codex/send.ts).

/** Built-ins Lectern answers with its own controls: the model and effort pickers, its fork, its side panel, its goal
 * pill (bare /goal), its rewind panel (Codex rewinds with Esc Esc, not a command). */
const ROUTED: Record<string, RoutedCommand> = { model: 'model', fork: 'fork', side: 'btw', btw: 'btw', rewind: 'rewind' };
/** Built-ins typed as they are: each starts a turn (/init, /plan with a prompt, /review with instructions), or changes
 * what Lectern follows on its own (/compact's boundary, /rename's title, /clear and /new's thread, /stop's background
 * terminals, a goal). Bare /review, /rename and /new open a panel of Codex's own (see `PANEL_BARE`). */
const SENDABLE = new Set('compact rename clear new plan init review stop clean goal'.split(' '));
/** Sendable built-ins whose bare form opens a picker or an editor of Codex's own (the review presets, the rename
 * prompt, a worktree choice in a repository): only with an argument. */
const PANEL_BARE = new Set(['review', 'rename']);
/** Every other built-in (and alias) of 0.177.3, and its service tier command /fast: a panel or a full-screen view
 * Lectern cannot drive, output that shows only in Codex's own terminal view (/diff, /status, /ps), the clipboard,
 * the terminal's own settings (the status line Lectern reads, the title, the TUI mode), the shared background server,
 * or leaving Codex. They stay in the terminal. */
const TERMINAL_ONLY = new Set(`presets daybreak ide permissions keymap vim setup-default-sandbox experimental approve memories skills import
hooks archive delete resume worktree app config recap voice agents dot copy export raw tui diff mention status daemon rc remote warnings cd pwd
cwd usage debug-config title statusline theme pets pet mcp apps plugins logout quit exit feedback rollout ps test-approval subagents
debug-m-drop debug-m-update fast`.split(/\s+/));
/** Codex's /goal objective limit (protocol MAX_THREAD_GOAL_OBJECTIVE_CHARS). */
export const CODEX_GOAL_LIMIT = 4000;
/** /goal's own words (case-insensitive, chatwidget/slash_dispatch.rs): any other text sets a goal. `edit` opens Codex's
 * goal editor. */
const GOAL_CONTROLS = /^(?:clear|pause|resume)$/iu;
/** Claude Code's words for clearing a goal: in Codex each would become a new goal named so. */
const CLAUDE_GOAL_CLEARS = /^(?:stop|off|reset|none|cancel)$/iu;

/** The name Codex reads a command by: `/goooal` is its /goal too. */
const canonical = (name: string) => /^go+al$/u.test(name) ? 'goal' : name;

/**
 * What sending this text means in a Codex conversation: a routed built-in opens Lectern's own control, a sendable one is
 * typed, any other built-in stays in the terminal, and a name Codex does not know is refused here (Codex would refuse
 * it too). Never `installed`: Codex's skills are `$name` mentions inside a prompt.
 */
export function codexCommandPolicy(text: string): CommandPolicy {
  const raw = slashCommandName(text);
  if (!raw) return { kind: 'text' };
  const name = canonical(raw), args = text.trim().slice(raw.length + 1).trim();
  if (name in ROUTED) return { kind: 'route', name: raw, target: ROUTED[name] };
  if (name === 'goal') {
    if (!args) return { kind: 'route', name: raw, target: 'goal' };
    if (/^edit$/iu.test(args)) return { kind: 'block', name: raw, message: t('codexCommands.goalEdit') };
    if (CLAUDE_GOAL_CLEARS.test(args)) return { kind: 'block', name: raw, message: t('codexCommands.goalClearWord', { word: args }) };
    if (!GOAL_CONTROLS.test(args) && [...args].length > CODEX_GOAL_LIMIT)
      return { kind: 'block', name: raw, message: t('shared.goalTooLong', { limit: CODEX_GOAL_LIMIT, count: [...args].length }) };
    return { kind: 'send', name: raw };
  }
  if (SENDABLE.has(name)) return PANEL_BARE.has(name) && !args ? { kind: 'block', name: raw, message: t('codexCommands.needsArgument', { name: `/${raw}` }) }
    : { kind: 'send', name: raw };
  if (TERMINAL_ONLY.has(name)) return { kind: 'block', name: raw, message: t('codexCommands.inTerminal', { name: `/${raw}` }) };
  return { kind: 'block', name: raw, message: t('codexCommands.unknown', { name: `/${raw}` }) };
}

/** Whether a sent text is a Codex command whose own text never becomes a prompt (no chat bubble waits for it): most write
 * none; /init and /plan <prompt> write another text (Codex's AGENTS.md request, the prompt alone), /review its card. */
export function codexPromptless(text: string): boolean {
  const raw = slashCommandName(text);
  return !!raw && ['compact', 'rename', 'goal', 'clear', 'new', 'stop', 'clean', 'init', 'plan', 'review'].includes(canonical(raw));
}

/** Whether sending `text` into an idle box starts a turn (a prompt, /compact, /init, a goal set or resumed, a review,
 * /plan with a prompt), so that Lectern counts it at work until Codex draws it (agy/send-start.ts). */
export function codexStartsTurn(text: string): boolean {
  const raw = slashCommandName(text);
  if (!raw) return true;
  const name = canonical(raw), args = text.trim().slice(raw.length + 1).trim();
  return name === 'compact' || name === 'init' || name === 'review' || (name === 'plan' && !!args) || (name === 'goal' && !/^(?:clear|pause)$/iu.test(args));
}

// The `/` list in a Codex conversation: only what the chat box can use, then the machine's skills (as `$name`).
const frequent = builtin('compact model fork side goal plan review'), rest = builtin('rename clear new init stop');
/** What a Codex built-in does, shown beside it where its name alone says too little. */
export const codexCommandNotes: Partial<Record<string, MessageKey>> = { goal: 'codexCommands.goalNote', side: 'codexCommands.sideNote',
  plan: 'codexCommands.planNote', review: 'codexCommands.reviewNote', init: 'codexCommands.initNote', clear: 'codexCommands.clearNote',
  new: 'codexCommands.newNote', stop: 'codexCommands.stopNote', rename: 'codexCommands.renameNote', fork: 'codexCommands.forkNote' };
/** Codex's commands for the typed prefix: its built-ins, then `skills` (the machine's own, codexSkillItems: inserted as `$name`). */
export function codexMatchingCommands(prefix: string, skills: CompletionItem[] = []): CompletionItem[] {
  return rankCommands(prefix, [...frequent, ...skills, ...rest]);
}
/** The machine's skills for a `$` prefix (Codex's own `$` list). */
export function codexMatchingSkills(prefix: string, skills: CompletionItem[] = []): CompletionItem[] {
  return rankCommands(prefix, skills);
}
