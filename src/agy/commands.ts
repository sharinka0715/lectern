import { sendableCommand } from '../shared/cli-commands';

/** The main process's check of what goes to agy as typed text (the chat box applies the same policy first). Returns
 * the name of a slash command that must still be one of the machine's skills (agy runs an unknown name as a similar one). */
export const assertAgySendable = (text: string): string | undefined => sendableCommand('agy', text);
