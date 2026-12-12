import { t } from './i18n';
import { slashCommandName, type CommandPolicy } from './native-commands';

// Codex CLI's slash commands as Lectern's box treats them. Lectern sends none of them yet (/compact, /goal, /side,
// /model and the others come with their own branches: PLAN.md): a command is refused with where it can be typed, and
// the `/` list is empty. Text that only starts with a slash ("/tmp/x is a path") is a prompt: the backend pastes it
// after a space, so that Codex does not read it as an unknown command (codex/send.ts).
export function codexCommandPolicy(text: string): CommandPolicy {
  const name = slashCommandName(text);
  return name ? { kind: 'block', name, message: t('codex.commandInTerminal', { name: `/${name}` }) } : { kind: 'text' };
}
