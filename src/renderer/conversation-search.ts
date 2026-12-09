/**
 * Find in the conversation (Ctrl+F, ⌘F on macOS): the text the conversation shows, matched across the
 * text nodes that Markdown, syntax colouring and the streaming fade (text-fade.ts) split it into, and
 * painted with the CSS Custom Highlight API. Nothing in the DOM changes, so React, the fades and the
 * scroll anchor never see a search.
 *
 * Searched: the messages' content (prompts, replies, the rows of tool calls and notices, what the
 * reader opened) and the task list. A tool call's input and output, and a thought, are in the DOM
 * only while open, so only then. Rows folded inside a closed group are, and a match there opens it.
 * "Body only" (the default) keeps to the prompts and replies (with the questions answered in them, and a
 * `!` command and its output):
 * no tool rows, notices, thoughts, subagent reports or task list.
 */

/** Where a match may be: the messages' content and the task list. */
const SCOPE = '.message-content, .conversation-tasks';
/** Body only: the text of the prompts and replies, the questions answered in them and what a `!` command printed… */
const BODY = '.message-content .user-text, .message-content .markdown, .message-content .answered-question, .message-content .shell-output-text';
/** …not that of a thought shown as text, a stand-in, or anything inside a tool row, notice or report. */
const NOT_BODY = '.reply-thought, [data-fade-placeholder], .tool-block, .peer-delivery';
/** Text not shown: KaTeX's MathML copy, content fading out, hidden or decorative elements. */
const SKIP = '.katex-mathml, [data-leaving], [hidden], [aria-hidden="true"]:not(.katex-html), script, style, textarea, input, select';
/** Elements whose text is apart from the text beside them: blocks, cells, and the separate parts of an activity row. */
const BLOCK = 'address, article, aside, blockquote, dd, details, div, dl, dt, figcaption, figure, h1, h2, h3, h4, h5, h6, hr, li, ol, p, pre, ' +
  'section, summary, table, tbody, td, tfoot, th, thead, tr, ul, .activity-verb, .activity-subject, .activity-label, .tool-state';
/** Between blocks: no query matches it (a space in the query matches whitespace only). */
const APART = '\u0000';
/** More matches than this are not painted or counted (the count shows "N+"). */
export const SEARCH_LIMIT = 2000;

/** The query as a pattern: literal text in any case; spaces in it match any run of whitespace (a line break too). */
export function searchPattern(query: string): RegExp | undefined {
  const words = query.trim().split(/\s+/u).filter(Boolean);
  if (!words.length) return;
  return new RegExp(words.map(word => word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('\\s+'), 'giu');
}

/** Each match of `pattern` in `text` as [start, end), at most `limit`; `more` when there were others. */
export function matchSpans(text: string, pattern: RegExp, limit = SEARCH_LIMIT) {
  const spans: [number, number][] = [];
  pattern.lastIndex = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (!match[0]) { pattern.lastIndex++; continue; }
    if (spans.length === limit) return { spans, more: true };
    spans.push([match.index, match.index + match[0].length]);
  }
  return { spans, more: false };
}

/** The piece holding the character at `offset`: the last start at or before it. */
export function pieceAt(starts: readonly number[], offset: number) {
  let low = 0, high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

/** Text pieces joined in order: those of different blocks apart, a line break (`<br>`) as a newline. */
export function joinPieces<T>(pieces: Iterable<{ text: string; block: unknown; item: T } | 'break' | 'end'>) {
  let text = '', block: unknown, open = false;
  const items: T[] = [], starts: number[] = [];
  for (const piece of pieces) {
    if (piece === 'break') { text += '\n'; continue; }
    if (piece === 'end') { if (open) text += APART; open = false; continue; }
    if (!piece.text) continue;
    if (open && piece.block !== block) text += APART;
    block = piece.block;
    open = true;
    starts.push(text.length);
    items.push(piece.item);
    text += piece.text;
  }
  return { text, items, starts };
}

export type ConversationText = ReturnType<typeof joinPieces<Text>>;

/** The elements whose text is searched, in reading order (none inside another). */
export function searchScopes(root: Element, bodyOnly: boolean) {
  if (!bodyOnly) return [...root.querySelectorAll(SCOPE)];
  return [...root.querySelectorAll(BODY)].filter(element => !element.closest(NOT_BODY) && !element.parentElement?.closest(BODY));
}

function* textPieces(root: Element, bodyOnly: boolean) {
  const blocks = new Map<Element, Element | null>();
  for (const scope of searchScopes(root, bodyOnly)) {
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: node => node instanceof Element
        ? node.matches(SKIP) ? NodeFilter.FILTER_REJECT : node.localName === 'br' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
        : NodeFilter.FILTER_ACCEPT,
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node instanceof Element) { yield 'break' as const; continue; }
      const parent = node.parentElement;
      if (!parent) continue;
      let block = blocks.get(parent);
      if (block === undefined) blocks.set(parent, block = parent.closest(BLOCK));
      yield { text: (node as Text).data, block, item: node as Text };
    }
    yield 'end' as const;
  }
}

/** The text the conversation under `root` shows (only that of its prompts and replies if `bodyOnly`),
 * with the text node each piece of it is in. */
export const conversationText = (root: Element, bodyOnly = false): ConversationText => joinPieces(textPieces(root, bodyOnly));

/** The matches of `query` in that text as ranges, in reading order. */
export function findMatches(content: ConversationText, query: string) {
  const pattern = searchPattern(query);
  if (!pattern) return { ranges: [] as Range[], more: false };
  const { spans, more } = matchSpans(content.text, pattern);
  const ranges = spans.map(([start, end]) => {
    const first = pieceAt(content.starts, start), last = pieceAt(content.starts, end - 1);
    const range = document.createRange();
    range.setStart(content.items[first], start - content.starts[first]);
    range.setEnd(content.items[last], end - content.starts[last]);
    return range;
  });
  return { ranges, more };
}

/** The closed `<details>` hiding a match (outermost first): opened to show it. Its summary is not hidden. */
export function foldsAround(range: Range) {
  const folds: HTMLDetailsElement[] = [];
  let child: Node = range.startContainer;
  for (let node = child.parentElement; node; child = node, node = node.parentElement)
    if (node instanceof HTMLDetailsElement && !node.open && !(child instanceof HTMLElement && child.localName === 'summary')) folds.unshift(node);
  return folds;
}

/** Of `ranges` (in reading order), the first starting at or after `from`; the last if none. */
export function nextFrom(ranges: readonly Range[], from: Range) {
  // A match whose text went (a preview replaced by the saved reply) collapsed to where it was.
  const after = (range: Range) => { try { return range.compareBoundaryPoints(Range.START_TO_START, from) >= 0; } catch { return false; } };
  const index = ranges.findIndex(after);
  return index < 0 ? ranges.length - 1 : index;
}

const mac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);
/** `key` with ⌘ on macOS or Ctrl elsewhere (Shift allowed, no other modifier). The terminal keeps
 * Ctrl+F and Ctrl+G for the program in it (Claude Code, a shell's readline); ⌘ never reaches it. */
export function commandKey(event: KeyboardEvent, key: string) {
  if (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey) return false;
  if (event.altKey || event.key.toLowerCase() !== key) return false;
  return mac || !(event.target instanceof Element && event.target.closest('.xterm'));
}

export const SEARCH_HIGHLIGHT = 'lectern-search';
export const SEARCH_CURRENT = 'lectern-search-current';
/** Each open search's matches: the two highlights hold those of every pane. */
const painted = new Map<object, { ranges: readonly Range[]; current?: Range }>();

function repaint() {
  if (typeof CSS === 'undefined' || !CSS.highlights) return;
  const all = new Highlight(), current = new Highlight();
  current.priority = 1;
  for (const entry of painted.values()) {
    for (const range of entry.ranges) if (range !== entry.current) all.add(range);
    if (entry.current) current.add(entry.current);
  }
  for (const [name, highlight] of [[SEARCH_HIGHLIGHT, all], [SEARCH_CURRENT, current]] as const) {
    if (highlight.size) CSS.highlights.set(name, highlight);
    else CSS.highlights.delete(name);
  }
}

/** Paint the matches of one search (`owner`), the current one apart; no ranges clears it. */
export function paintMatches(owner: object, ranges: readonly Range[], current?: Range) {
  if (ranges.length) painted.set(owner, { ranges, current });
  else painted.delete(owner);
  repaint();
}
