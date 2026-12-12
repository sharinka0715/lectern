// Each CLI's slash commands as Lectern's composer treats them: what sending one means (CommandPolicy), its `/` list
// and the notes beside its built-ins. Claude Code's are native-commands.ts and completion-commands.ts, Antigravity
// CLI's agy-commands.ts, Codex CLI's codex-commands.ts. A CLI whose backend lists its skills (CliBackend.skillCatalog) gets them as `installed`.
import { t, type MessageKey } from './i18n';
import { builtinCommandNotes, matchingCommands } from './completion-commands';
import { commandPolicy, type CommandPolicy } from './native-commands';
import { agyCommandNotes, agyCommandPolicy, agyMatchingCommands } from './agy-commands';
import { codexCommandNotes, codexCommandPolicy, codexMatchingCommands, codexMatchingSkills, codexPromptless } from './codex-commands';
import type { CompletionItem } from './types';
import type { CliKind } from './cli-kinds';

export interface CliCommands {
  /** What sending `text` means in a conversation of this CLI. */
  policy(text: string): CommandPolicy;
  /** The `/` list for the typed prefix: the CLI's built-ins, with `installed` (the machine's skills or commands). */
  matching(prefix: string, installed?: CompletionItem[]): CompletionItem[];
  /** What a built-in does, beside it in the list where its name alone says too little. */
  notes: Partial<Record<string, MessageKey>>;
  /** A CLI that names its skills in a prompt with a sigil (Codex CLI's `$name`): the sigil, and its list for a prefix. */
  skills?: { sigil: '$'; matching(prefix: string, installed?: CompletionItem[]): CompletionItem[] };
  /** A sent command that writes no prompt of its own (no chat bubble waits for one), beyond Claude Code's /compact,
   * /rename and /goal. */
  promptless?(text: string): boolean;
}

/** The main process's check of what goes to the CLI as typed text (the chat box applies the same policy first): a
 * refused or routed command throws; returns the name of a slash command that must still be one of the machine's
 * skills or commands (`installed`). */
export function sendableCommand(kind: CliKind, text: string): string | undefined {
  const policy = CLI_COMMANDS[kind].policy(text);
  if (policy.kind === 'block') throw new Error(policy.message);
  if (policy.kind === 'route') throw new Error(t('controller.routedCommand', { name: policy.name, target: policy.target }));
  return policy.kind === 'installed' ? policy.name : undefined;
}

export const CLI_COMMANDS: Record<CliKind, CliCommands> = {
  claude: { policy: commandPolicy, matching: matchingCommands, notes: builtinCommandNotes },
  agy: { policy: agyCommandPolicy, matching: agyMatchingCommands, notes: agyCommandNotes },
  codex: { policy: codexCommandPolicy, matching: codexMatchingCommands, notes: codexCommandNotes,
    skills: { sigil: '$', matching: codexMatchingSkills }, promptless: codexPromptless },
};
