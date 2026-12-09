import { nativePromptText } from './native-prompt';

/**
 * Claude Code's bash mode: a box that starts with `!` runs the rest as a shell command, in Claude Code
 * itself (2.1.300–2.1.340 alike). Nothing is written while it runs; once it ends, two user records
 * without a prompt's origin: `<bash-input>command</bash-input>`, then
 * `<bash-stdout>…</bash-stdout><bash-stderr>…</bash-stderr>`: all it printed (stdout and stderr together) under
 * stdout, or under stderr when it failed; Claude Code's own notes ("Shell cwd was reset to …") under stderr;
 * "(Bash completed with no output)" when it printed nothing; colours kept as ANSI codes. Claude Code may then
 * ask the model about it (it does in the cc-matrix sandbox), whose reply follows in the same turn. Stopped
 * while it runs (Esc, Ctrl+C), it writes nothing of it and puts the command back into its box (still in bash
 * mode). Sampled with scripts/cc-matrix/probe-bang.mjs.
 */

/** The command of a `<bash-input>` record's text. */
export function bashInputCommand(text: string): string | undefined {
  const match = /^<bash-input>([\s\S]*)<\/bash-input>$/u.exec(text);
  return match && !match[1].includes('<bash-input>') ? match[1] : undefined;
}

/** What a bash-mode command printed, from its output record's text. */
export function bashOutputText(text: string): { stdout: string; stderr: string } | undefined {
  const match = /^(?:<bash-stdout>([\s\S]*?)<\/bash-stdout>)?(?:<bash-stderr>([\s\S]*?)<\/bash-stderr>)?$/u.exec(text);
  return match && (match[1] !== undefined || match[2] !== undefined) ? { stdout: match[1] ?? '', stderr: match[2] ?? '' } : undefined;
}

/** The command a chat message starting with `!` runs (Claude Code switches its box to bash mode on it). */
export function sentShellCommand(text: string): string | undefined {
  return text.startsWith('!') ? text.slice(1) : undefined;
}

/** A `!` message sent from the chat and the command Claude Code recorded for it. */
export function sameShellCommand(sent: string, command: string): boolean {
  const typed = sentShellCommand(sent);
  return typed !== undefined && nativePromptText(typed) === nativePromptText(command);
}
