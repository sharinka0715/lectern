/** One step of putting text into Claude Code's input box: literal keys, a paste, or Ctrl+J. */
export type InputStep = { kind: 'type' | 'paste'; text: string } | { kind: 'newline' };

/** Characters per literal send-keys: short enough that Claude Code never takes one read as a paste (800). */
const TYPED_CHUNK = 200;
/** Characters per paste of a single line: Claude Code collapses a paste over 800 characters. */
const PASTED_PIECE = 600;
/** Up to this length a single line goes as one paste, as before (typing it gains nothing). */
const WHOLE_PASTE = 600;
/** Longer text is pasted whole: typing it would take too long. */
const TYPED_LIMIT = 20_000;

const pieces = (text: string, size: number) => text.match(new RegExp(`[\\s\\S]{1,${size}}`, 'gu')) ?? [];

/**
 * How Lectern puts `text` into Claude Code's input box, or undefined to paste it whole (a short single
 * line, or very long text). Claude Code collapses a paste of more than two line breaks or 800 characters
 * into "[Pasted text #N +M lines]": the box no longer shows the text, and 2.1.334 then sends a leading
 * /goal as a plain prompt instead of running it. So multi-line or long text is typed, Ctrl+J between its
 * lines, in literal chunks short enough not to be taken as a paste. Some lines are pasted on their own,
 * in pieces of one line that are never collapsed: the first line when the text starts with / or ! (typed
 * key by key, they open the command list or shell mode), and a line with a tab (a key of its own; a paste
 * turns it into spaces, as before). Carriage returns become line breaks, as in a paste.
 */
export function inputSteps(input: string): InputStep[] | undefined {
  const text = input.replace(/\r\n?/g, '\n');
  if (!text.includes('\n') && text.length <= WHOLE_PASTE || text.length > TYPED_LIMIT) return;
  const steps: InputStep[] = [];
  const leading = /^[/!]/.test(text);
  text.split('\n').forEach((line, index) => {
    if (index) steps.push({ kind: 'newline' });
    const pasted = index === 0 && leading || line.includes('\t');
    for (const piece of pieces(line, pasted ? PASTED_PIECE : TYPED_CHUNK)) steps.push({ kind: pasted ? 'paste' : 'type', text: piece });
  });
  return steps;
}

/**
 * tmux reads an argument that ends in ";" as the end of a command: the ";" is dropped (so typed
 * "int x = 1;" lost it), and "\;" there is a literal ";". A backslash before the last ";" keeps the
 * argument as it is, a "\;" at its end included.
 */
export function tmuxLiteral(arg: string): string {
  return arg.endsWith(';') ? `${arg.slice(0, -1)}\\;` : arg;
}
