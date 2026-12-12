/**
 * Claude Code's /btw side question, as Lectern shows it. Claude Code answers in a panel that
 * takes the place of its input box (no tools, nothing written to the transcript) and keeps the
 * exchanges of this process for later side questions. Lectern reads the answer off that panel,
 * closes it, and keeps what it read here.
 */

/** A run of answer text with the look Claude Code gave it. `tone` is a colour family (syntax
 * colours, links); `code` the bright white of inline code. */
export interface BtwRun {
  text: string;
  bold?: true;
  italic?: true;
  underline?: true;
  dim?: true;
  code?: true;
  tone?: 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan';
}
/** One line of the answer with Claude Code's wrapping undone: `indent` cells before it, and the
 * width of a list marker it starts with (`hang`), so that its continuation lines up after it. */
export interface BtwLine { indent: number; hang?: number; runs: BtwRun[] }

export interface BtwExchange {
  id: string;
  question: string;
  /** asking: being typed into Claude Code; answering: its panel shows "Answering…"; done: read;
   * failed: Lectern could not ask or read it (`error`); cancelled: the panel closed before an answer. */
  status: 'asking' | 'answering' | 'done' | 'failed' | 'cancelled';
  answer?: BtwLine[];
  error?: string;
  /** Claude Code kept it in its own list (later side questions see it; the newest can be forked). */
  native?: boolean;
  /** Forked into a background agent of the conversation (Claude Code's "f to fork"). */
  forked?: boolean;
  at: number;
}

export interface BtwState {
  exchanges: BtwExchange[];
  /** Lectern's side panel is shown. */
  open: boolean;
  /** A fork or a clearing of the history is being done in Claude Code. */
  busy?: 'fork' | 'clear';
}

/** The question of `/btw <question>` (one line, as Claude Code's panel lists it); '' for a bare `/btw`. */
export function btwQuestion(text: string): string | undefined {
  // Codex CLI's /side is its /btw (shared/codex-commands.ts routes both here).
  const match = /^\/(?:btw|side)(?:\s+([\s\S]*))?$/iu.exec(text.trim());
  return match ? (match[1] ?? '').replace(/\s+/gu, ' ').trim() : undefined;
}

/** The answer as plain text (copied), indentation kept. */
export function btwText(lines: BtwLine[]): string {
  return lines.map(line => ' '.repeat(line.indent) + line.runs.map(run => run.text).join('')).join('\n').replace(/\n+$/u, '');
}
