import type { TaskOutputRead, TaskOutputWindow } from '../backend/task-output-files';

/**
 * Codex CLI's background terminals (0.177.3, sandbox-probed). Codex keeps a running command's output in memory only
 * (core/src/unified_exec: no file); the TUI shows it nowhere but in `/ps`, which prints into its own history
 * (tui/src/history_cell/exec.rs: "Background terminals", then each command, its first 80 characters with ↵ for line
 * breaks and " [...]" when cut, and its last three output lines after "↳ "). A command's whole output comes with its
 * CommandExecution item when it ends (64 KiB, cut in the middle past that), which the transcript turns into its task
 * notification. So the task column shows a running terminal's last lines (read with /ps, only while it is looked at),
 * and an ended one's whole output.
 */

export interface PsEntry { command: string; cut: boolean; lines: string[] }
/** The newest `/ps` listing on a screen (its rows as captured, no styles): undefined when none shows. */
export function parsePsView(screen: string): PsEntry[] | undefined {
  const rows = screen.replace(/\n$/, '').split('\n');
  const head = rows.map(row => row.trimEnd()).lastIndexOf('Background terminals');
  if (head < 0) return;
  const entries: PsEntry[] = [];
  for (const row of rows.slice(head + 1)) {
    if (!row.trim()) { if (entries.length) break; continue; }
    if (/^ {2}• No background terminals running\.$/.test(row.trimEnd())) return [];
    const command = /^ {2}• (.*)$/.exec(row.trimEnd());
    if (command) { const cut = command[1].endsWith(' [...]'); entries.push({ command: cut ? command[1].slice(0, -6) : command[1], cut, lines: [] }); continue; }
    const line = /^ {4}(?:↳ | {2})(.*)$/.exec(row);
    if (line && entries.length) { entries.at(-1)!.lines.push(line[1].trimEnd()); continue; }
    break;
  }
  return entries;
}
/** How /ps shows a command: its first 80 characters, line breaks as ↵ (graphemes counted as code points here). */
export const psCommand = (command: string) => [...command.replace(/\r?\n/g, '↵')].slice(0, 80).join('');
/** The entry of `command` in a /ps listing: the same text, or (cut to the pane's width) its start. */
export function psEntry(entries: readonly PsEntry[], command: string): PsEntry | undefined {
  const shown = psCommand(command);
  return entries.find(entry => entry.command === shown) ?? entries.find(entry => entry.cut && entry.command.length > 8 && shown.startsWith(entry.command));
}

/** A text as a task output read (task-output-reader.ts Window): the whole of it each time, unchanged when its stamp is
 * the one the reader holds. */
export function textOutput(text: string, window: TaskOutputWindow, kind: 'ended' | 'running'): TaskOutputRead {
  const bytes = Buffer.from(text, 'utf8');
  let hash = 0;
  for (const byte of bytes) hash = (hash * 31 + byte) >>> 0;
  const stamp = `codex-${kind}:${bytes.length}:${hash}`, inode = `codex-${kind}`;
  if (window.known === stamp) return { found: true, stamp, inode, size: bytes.length, unchanged: true };
  const from = Math.max(0, bytes.length - Math.max(1, window.limit));
  return { found: true, stamp, inode, size: bytes.length, start: from, mode: 'tail', bytes: bytes.subarray(from) };
}
