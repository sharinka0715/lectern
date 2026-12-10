import type { CompletionItem } from './types';
import type { MessageKey } from './i18n';

// Only built-ins the chat box can use are offered: the allow-listed commands and
// those Lectern answers with its own controls (see native-commands.ts).
const common = 'compact context model effort rewind fork btw';
const other = 'goal cost init review security-review pr-comments release-notes todos rename';
/** What a built-in does, shown beside it in the list where its name alone says too little. */
export const builtinCommandNotes: Partial<Record<string, MessageKey>> = { goal: 'composer.goalNote', btw: 'composer.btwNote' };
export const builtin = (names: string): CompletionItem[] => names.split(' ').map(value => ({value, kind:'command', source:'builtin'}));
const frequent = builtin(common), rest = builtin(other);
/** Commands whose name starts with, or contains, the prefix (the first of each name), at most 40, in list order per rank. */
export function rankCommands(prefix: string, items: CompletionItem[]): CompletionItem[] {
  const needle = prefix.normalize().toLowerCase(), seen = new Set<string>();
  const rank = (v: string) => !needle ? 0 : v === needle ? 0 : v.startsWith(needle) ? 1 : v.split(':').at(-1)?.startsWith(needle) ? 2 : v.includes(needle) ? 3 : 4;
  return items.filter(i => { if (seen.has(i.value)) return false; seen.add(i.value); return true; })
    .map(item => ({item, score:rank(item.value.normalize().toLowerCase())})).filter(r => r.score < 4)
    .sort((a,b) => a.score-b.score).slice(0,40).map(r => r.item);
}
/** Claude Code's list: the frequent built-ins, the machine's skills and commands, then the other built-ins. */
export function matchingCommands(prefix: string, installed: CompletionItem[] = []): CompletionItem[] {
  return rankCommands(prefix, [...frequent, ...installed, ...rest]);
}
