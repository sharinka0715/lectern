import { t } from '../shared/i18n';

/** agy slash commands Lectern lets through as messages: they run without a panel of their own.
 * /clear starts a new conversation in the same terminal (the backend follows it). The rest open agy's
 * own panels (/model, /resume, /rewind, …) or would change how Lectern reads the terminal
 * (/statusline): those stay in the terminal. Plain text, and text with a "/" anywhere but at the
 * start, is a message. */
const PASSED = new Set(['compact', 'clear', 'new']);

export function assertAgySendable(text: string): void {
  const command = /^\/([a-z][\w-]*)(?:\s|$)/i.exec(text.trimStart())?.[1]?.toLowerCase();
  if (!command || PASSED.has(command)) return;
  throw new Error(t('agy.commandInTerminal', { name: `/${command}` }));
}
