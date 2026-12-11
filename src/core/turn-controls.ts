import { classifySessionScreen, stripTerminalEscapes, withoutEditorNotices, withoutTaskRows } from './screen';
import { hasHints, keyHints } from './key-hints';
import { nativeTaskPanel } from './native-task-screen';
import { namedEditorBorder } from './editor-border';
import { withoutGoalIndicator } from './goal-screen';
import { completionBlocks } from './slash-completions';
import { hasStyles, styledRows } from './screen-styles';
import { retryHints } from './api-error-recovery';
import type { RewindMenu } from '../shared/turn-controls';

const effortBadge = /^\s*[◐◉○◌●]\s+\S+\s*·\s*\/effort\s*$/u;
/** The spinner row of a running turn or /compact: a glyph, a gerund with an ellipsis and optional metrics. */
export const liveSpinner = /^[·✢✳✶✻✽✺*] +\S.*?(?:…|\.{3})(?: +\([^()]*\))?$/u;
/** The spinner row while Claude Code waits to send a failed request again; up to 2.1.321 the footer
 * then has no "esc to interrupt" either. */
export const retryingSpinner = /^[·✢✳✶✻✽✺*] +API error · retrying in \d+\s*s · attempt \d+\/\d+$/iu;
/** The upper (or lower) border of a box scrolled past part of its draft: "─── ↑ 16 more ───". */
const scrolledRule = /^\s*[─━]{3,} [↑↓] \d+ more [─━]+\s*$/u;

/** The row right above the input box whose top border is `top`. Skips blank rows, the
 * effort badge, the task list, and the tip Claude Code shows under its spinner
 * ("⎿  Tip: …", wrapped onto indented rows). Notices are blanked by `withoutEditorNotices`. */
export function rowAboveEditor(lines: string[], top: number): number {
  let end = top - 1;
  const skip = () => { while (end >= 0 && (!lines[end].trim() || effortBadge.test(lines[end]))) end--; };
  skip();
  if (/^\s+[✔◼◻]\s/u.test(lines[end] ?? '')) {
    const start = nativeTaskPanel(lines)?.start;
    if (start !== undefined && lines.slice(start + 1, end + 1).every(l => !l || /^\s+[✔◼◻]\s/u.test(l))) end = start - 1;
    skip();
  }
  let tip = end;
  while (tip >= 0 && /^ {5,}\S/u.test(lines[tip])) tip--;
  if (tip >= 0 && /^ {2}⎿\s+Tip: /u.test(lines[tip])) { end = tip - 1; skip(); }
  return end;
}

// Named sessions put their title into the editor border, any width of it (editor-border.ts).
// The menu may also show a tmux mouse/focus advisory in its upper rule.
const plainRule = /^\s*(?:[─━▔]{5,}|[─━▔]{5,} [^\n]+ [─━▔]+)\s*$/u;
const isRule = (line: string) => plainRule.test(line) || namedEditorBorder.test(line);
const linesOf = (view: string) => stripTerminalEscapes(view).replace(/\u00a0/g, ' ').split('\n').map(line => line.trimEnd());
/** The rows every reader of the input box parses (`turnComposer`, turn progress): task
 * rows below the footer dropped, notices on top of the box blanked (the goal indicator's
 * ticking timer with them, goal-screen.ts). Rows above the task
 * rows keep their index, so `turnComposer(view).top` is the same row here and in the
 * pane; a count from the bottom is not. */
export function composerLines(view: string): string[] {
  return withoutEditorNotices(withoutGoalIndicator(withoutTaskRows(linesOf(view))));
}
function lastMatch(lines: string[], test: (line: string, index: number) => boolean): number {
  for (let i = lines.length - 1; i >= 0; i--) if (test(lines[i], i)) return i;
  return -1;
}
/** The upper border while Up/Down browse the prompt history: "─── History 24/24 ───" (2.1.332–2.1.345). The box
 * then shows an earlier prompt, not a draft: `recall` in turnComposer. */
const historyBorder = /[─━] History \d+\/\d+ [─━]/u;
const queueHint = /^Press up to (?:edit queued messages|select a queued message(?: to edit|, then Enter to edit it))(?:, (?:or )?Enter to send them now)?$/i;
const withoutCursorStyle = /\x1b\[(?:0|7|27|39|49)(?:;(?:0|7|27|39|49))*m/g;

function composerPlaceholder(text: string, rows: string[], painted: string[], view: string) {
  const fixed = queueHint.test(text) || /^Try ["“].+["”]$/iu.test(text) || retryHints.includes(text);
  if (!hasStyles(view)) return fixed ? 'fallback' : undefined;
  // NO_COLOR still paints the cursor. Fall back only for a known string with
  // the cursor at its first cell and no other styling anywhere in the capture.
  const cursorOnly = fixed && !hasStyles(view.replace(withoutCursorStyle, ''));
  const styled = styledRows(painted.join('\n'));
  let characters = 0;
  for (const [index, row] of styled.entries()) {
    if (row.text.replace(/\u00a0/g, ' ').trimEnd() !== rows[index]) return;
    const chars = [...row.text];
    for (let i = 2; i < chars.length; i++) {
      if (/\s/u.test(chars[i])) continue;
      const cell = row.cells[i];
      // Ink paints the first placeholder character as the cursor, without dim.
      // A draft can have the same cursor cell, but its other characters are normal.
      // Told the terminal lost focus (tmux focus-events), Claude Code paints no cursor
      // until the next key: the first character is then dim like the rest.
      const cursor = characters === 0 && index === 0 && i === 2 && cell.inverse;
      if (cell.bg || cell.fg || cell.bold || cell.italic || cell.underline ||
          !cursor && !((cursorOnly || cell.dim) && !cell.inverse)) return;
      characters++;
    }
  }
  if (characters < 2) return;
  if (cursorOnly) return 'fallback';
  const full = rows.length === 1 && !text.endsWith('…') && !text.endsWith('...');
  return fixed || !full ? 'fixed' : 'suggestion';
}

/** The current boxed editor only. Ignore identical text printed above it by tools or assistants.
 * In bash mode (a draft typed after `!`, or a command Claude Code put back after a stop) the box's first
 * row starts with `!` instead of ❯: `shell`, its text with the `!` in front as the chat would send it,
 * never empty (Ctrl+C and Ctrl+U keep bash mode; Esc or Backspace in the empty box leave it, 2.1.300–2.1.340;
 * so does Ctrl+U there, 2.1.332–2.1.345). `queuedShell`: a `!` command waits in the queue while the reply runs;
 * `recall`: the box shows a prompt from the history (Up/Down), not a draft. */
export function turnComposer(view: string, paintedView = view) {
  const lines = composerLines(view);
  let end = lines.length - 1;
  while (end >= 0 && !lines[end]) end--;
  let bottom = end;
  while (bottom >= 0 && !isRule(lines[bottom]) && !scrolledRule.test(lines[bottom])) bottom--;
  if (bottom < 2 || end - bottom > 5) return;
  let top = bottom - 1;
  while (top >= 0 && !isRule(lines[top]) && !scrolledRule.test(lines[top])) top--;
  // A draft taller than the box (2.1.326+) scrolls: "↑ N more" in the upper border, and its
  // first row shown is no longer the ❯ one. Such a box shows only part of its text.
  const partial = top >= 0 && scrolledRule.test(lines[top]);
  const shell = !partial && /^!(?: |$)/u.test(lines[top + 1] ?? '');
  const first = partial ? /^ {2}(.*)$/u.exec(lines[top + 1] ?? '') : lines[top + 1]?.match(shell ? /^!(?: (.*))?$/u : /^❯(?: (.*))?$/u);
  if (top < 0 || !first || bottom <= top + 1) return;
  const continuation = lines.slice(top + 2, bottom);
  if (!continuation.every(line => !line || line.startsWith('  '))) return;
  const text = (shell ? '!' : '') + [first[1] ?? '', ...continuation.map(line => line.slice(2))].join('\n');
  const mismatch = paintedView !== view && stripTerminalEscapes(paintedView) !== view;
  const placeholder = !text || mismatch || shell ? undefined
    : composerPlaceholder(text, lines.slice(top + 1, bottom), paintedView.split('\n').slice(top + 1, bottom), paintedView);
  const footer = lines.slice(bottom + 1, end + 1).join('\n');
  // A prompt appearing below a previous editor supersedes that editor. Only
  // the slash completion for the exact draft is used when opening /rewind.
  if (/^\s*(?:[❯>]\s+(?!\/(?:rewind|fork|branch)(?:\s|$))|Permission required|Do you (?:want to|trust)|Enter to confirm)/im.test(footer)) return;
  // Slash completions occupy the footer too, but a permission picker never owns
  // this editor. Require live evidence for every in-turn submission: the interrupt
  // hint, or (Claude Code 2.1.316 has no such hint) the spinner right above the box.
  const spinner = lines[rowAboveEditor(lines, top)] ?? '';
  const running = /(?:^|[·\s])esc to interrupt(?:[·\s]|$)/i.test(footer) || liveSpinner.test(spinner) || retryingSpinner.test(spinner);
  const queued: string[] = [];
  // A `!` command queued among them (its row starts with `!`, no ❯): the native Up leaves it queued (2.1.332–2.1.345).
  let queuedShell = false;
  if (running) {
    // 2.1.316 marks the last queued prompt with the bare "ctrl+x ctrl+s to send now".
    const marker = lastMatch(lines.slice(0,top), line => /^\s*(?:⎿\s*Queued(?:\s*·\s*.+)?|ctrl\+x ctrl\+s to send now)\s*$/iu.test(line));
    if (marker >= 0 && !lines.slice(marker + 1,top).some(line => /^[❯●⏺]/u.test(line))) {
      let i = marker - 1;
      while (i >= 0) {
        while (i >= 0 && !lines[i]) i--;
        // A queued prompt: its ❯ row, then rows indented two spaces (wrapped or its own lines). A blank
        // line in the prompt is a blank row among them; blank rows also separate queued prompts.
        let start = i;
        while (start >= 0 && !/^❯ /u.test(lines[start]) && (!lines[start] || lines[start].startsWith('  ') && !/^\s*[⎿❯●⏺]/u.test(lines[start]))) start--;
        const prompt = /^❯ (.+)/u.exec(lines[start] ?? '');
        if (!prompt) { queuedShell = /^! \S/u.test(lines[start] ?? ''); break; }
        queued.unshift([prompt[1], ...lines.slice(start + 1,i + 1).map(line => line.trimStart())].join('\n'));
        i = start - 1;
      }
    }
  }
  // `top` (the upper border) is the same row here and in the pane. `tailLines` counts from
  // it to the end of the capture, task rows included, for the input guard's `tail -n`; the
  // guard then compares only the rows down to the footer (composer-frame-guard.ts, taskRowsGuard).
  return { text, empty: !mismatch && (!text || !!placeholder), placeholder, suggestion: !running && placeholder === 'suggestion' ? text : undefined,
    running, queued, top, tailLines: linesOf(view).length - top, ...(partial && { partial: true as const }), ...(shell && { shell: true as const }),
    ...(queuedShell && { queuedShell: true as const }), ...(historyBorder.test(lines[top] ?? '') && { recall: true as const }) };
}

/** Claude Code's box is empty but for its hint "Press up to edit queued messages" (U+00A0 after ❯ on screen):
 * Up then takes every editable queued message back into the box, oldest first, one per line (2.1.332–2.1.345). */
export function queueHintShown(editor: ReturnType<typeof turnComposer>) {
  return !!editor?.empty && editor.text === 'Press up to edit queued messages';
}

/** The description of the focused slash completion right beside the boxed draft `command`:
 * the block of completion rows right above the box's upper border, or right below its lower
 * one. A description wrapped onto further rows (a skill's long one, 2.1.330) is joined.
 * Rows printed earlier in the viewport, by an assistant or a tool, do not count. */
export function focusedTurnCommandDescription(view: string, command: '/rewind' | '/branch' | '/fork' | '/btw') {
  const editor = turnComposer(view);
  if (editor?.text !== command) return;
  // Not composerLines: a wrapped description row can reach the right edge like a notice does.
  const lines = linesOf(view), box = editor.top + 1;
  if (lines[box] !== '❯ ' + command) return;
  const above = lines.slice(0, editor.top), below = lines.slice(box + 2);
  const upper = completionBlocks(above).find(block => block.end === above.length);
  const lower = completionBlocks(below).find(block => block.start === 0);
  const focused = (upper ?? lower)?.focused;
  if (upper && lower || focused?.length !== 1 || focused[0].command !== command) return;
  return focused[0].description;
}

/** 中断只需要确认当前回合正在运行。排队或粘贴才需要空输入框。 */
export function canInterruptTurn(viewport: string, nativeStatus?: string, editor = turnComposer(viewport)): boolean {
  if (!viewport.trim() || nativeStatus === 'waiting' || nativeStatus === 'shell') return false;
  const status = classifySessionScreen(viewport).status;
  if (status === 'waiting' || status === 'error') return false;
  if (!editor) {
    const footer = stripTerminalEscapes(viewport).trimEnd().split('\n').at(-1) ?? '';
    if (/\b(?:esc to cancel|enter to (?:confirm|continue|select))\b/i.test(footer) || readRewind(viewport)) return false;
  }
  // Claude Code stays busy after its reply while background subagents or
  // workflows run; the empty prompt is back then and there is no turn to stop.
  return (nativeStatus === 'busy' && status !== 'idle') || status === 'working' || !!editor?.running;
}

const visibleText = (text: string) => text.replace(/\s+/gu, '');
/**
 * Whether the input box holds `prompt`, as Claude Code puts a stopped prompt back: the same text
 * apart from how the box wraps it. A box too short for it shows only its last rows (the
 * cursor sits at the end): up to 2.1.321 starting with ❯ anyway, from 2.1.326 under "↑ N more".
 */
export function boxHolds(editor: { text: string; partial?: boolean } | undefined, prompt: string): boolean {
  const shown = visibleText(editor?.text ?? ''), whole = visibleText(prompt);
  if (!shown || !whole) return false;
  if (shown === whole) return true;
  return (!!editor?.partial || editor!.text.split('\n').length >= tallBox) && whole.endsWith(shown);
}
/** The fewest rows a box shows before it scrolls (Claude Code 2.1.300–2.1.332 show more). */
const tallBox = 8;

// Guard all active menu bytes, not unrelated history animations above its rule.
// tmux capture-pane always ends with a newline, which is not a separate row.
export function rewindGuardLines(view: string) {
  if (!readRewind(view)) return;
  const lines = linesOf(view);
  const start = lastMatch(lines, (line, i) => line.trim() === 'Rewind' && i > 0 && isRule(lines[i-1]));
  return start < 0 ? undefined : lines.length - start - 1;
}

/** The list's key hints (2.1.337 adds "↑/↓ to navigate" in front; any order, key-hints.ts). */
const rewindListFooter = { test: (row: string) => hasHints(row, 'Enter to continue', 'Esc to cancel') };
const rewindChoice = /^(?:(❯)\s+)?(?:([↑↓])\s+)?(\d+)\. (Restore code and conversation|Restore conversation and code|Restore conversation|Restore code|Summarize from here|Summarize up to here|Never mind)(?:: (.*))?$/u;
export function readRewind(view: string): RewindMenu | undefined {
  const lines = linesOf(view);
  const title = lastMatch(lines, (line, i) => line.trim() === 'Rewind' && i > 0 && isRule(lines[i-1]));
  if (title < 0) return;
  const body = lines.slice(title + 1).join('\n').trim();
  const blocks = body.split(/\n\s*\n/u);
  let rows: RewindMenu['rows'] = [], focused = -1, stage: RewindMenu['stage'], message: string | undefined;
  const notes: string[] = [], warnings: string[] = [];
  let before = 0, after = 0;
  if (/^Restore the (?:code and\/or )?conversation to the point before…$/u.test(blocks[0]) && rewindListFooter.test(blocks.at(-1)?.trim() ?? '')) {
    stage = 'checkpoint';
    const entries = blocks.slice(1,-1).join('\n\n').split('\n');
    const overflow = (line: string, arrow: string) => new RegExp(`^\\s+${arrow} ([1-9]\\d{0,6}) more$`, 'u').exec(line)?.[1];
    const up = overflow(entries[0] ?? '', '↑');
    if (up) { before = Number(up); entries.shift(); }
    const down = overflow(entries.at(-1) ?? '', '↓');
    if (down) { after = Number(down); entries.pop(); }
    for (const block of entries.join('\n').trimEnd().split(/\n\s*\n/u)) {
      const [head, ...detail] = block.split('\n');
      const indent = lines[title].length - lines[title].trimStart().length;
      if (!head.startsWith(' '.repeat(indent))) return;
      const match = /^(?:(❯) |  )(.+)$/u.exec(head.slice(indent));
      if (!match) return;
      if (match[1]) { if (focused >= 0) return; focused = rows.length; }
      rows.push({ label: match[2].trim(), detail: detail.map(line => line.trim()).join(' ') || undefined });
    }
  } else if (/^(?:Restore|Confirm you want to restore) (?:the conversation )?to the point before you sent this message:$/.test(blocks[0])) {
    // The quoted prompt, then what the focused choice does ("The code will be restored -1 in a.txt."), the
    // numbered choices and warnings ("⚠ Restored files go back whole, …"). Up to 2.1.321 the choices
    // scroll: an arrow marks a row with more beyond it. Focused, a summary's row takes optional context.
    stage = 'confirm';
    const quote = blocks[1]?.split('\n').map(line => /^\s*│ ?(.*)$/u.exec(line)?.[1]);
    if (!quote?.length || quote.some(line => line === undefined)) return;
    message = quote.filter(line => !/^\(.+ ago\)$/.test(line!)).join('\n').trim();
    let first: number | undefined;
    for (const raw of blocks.slice(2).join('\n').split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      const item = rewindChoice.exec(line);
      if (item) {
        const [, focus, arrow, number, label, input] = item;
        if (first === undefined) { first = Number(number); before = first - 1; }
        else if (Number(number) !== first + rows.length || warnings.length) return;
        if (arrow === '↓') after = 1;
        if (focus) { if (focused >= 0) return; focused = rows.length; }
        rows.push({ label, ...(input !== undefined && { input: input === 'add context (optional)' ? '' : input }) });
      } else if (!rows.length) notes.push(line);
      // 2.1.340 puts key hints under the choices ("Enter to confirm · Esc to go back").
      else if (keyHints(line) && hasHints(line, 'Enter to confirm')) continue;
      else if (line.startsWith('⚠')) warnings.push(line.replace(/^⚠\s*/u, ''));
      else if (warnings.length) warnings[warnings.length - 1] += ' ' + line;
      else return;
    }
    // The rows may stop short of "Never mind" (2.1.326 drops it, unmarked, while a summary is focused).
    if (!rows.some(row => row.label === 'Restore conversation')) return;
  } else return;
  if (focused < 0 || !rows.length) return;
  return { stage, rows, focused, message, before, after, ...(notes.length && { notes }), ...(warnings.length && { warnings }),
    // A list's code changes ("a.txt +1") are drawn some time after it opens: the same menu either way.
    signature: JSON.stringify([stage, rows.map(row => stage === 'checkpoint' ? row.label : row), focused, message, before, after]) };
}
