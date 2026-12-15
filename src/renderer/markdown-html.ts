import type { Parent, Root, RootContent } from 'mdast';

/**
 * HTML in a reply, as some models write it (`<br>` in a table cell, `<b>`, `<sup>`, `<details>`):
 * the tags below become the elements they name, the rest stays text. A tag counts only when it
 * closes (or needs no closing): an unmatched `<b>`, or `Vec<String>` in prose, is shown as written.
 * Only a few attributes are kept (a link's address, an image's description); comments are hidden.
 */
const PAIRED = new Set([
  'b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'ins', 'sup', 'sub', 'kbd', 'mark', 'small', 'code', 'span',
  'abbr', 'q', 'cite', 'var', 'samp', 'a', 'p', 'div', 'center', 'details', 'summary', 'blockquote', 'pre', 'ul', 'ol',
  'li', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'dl', 'dt',
  'dd', 'figure', 'figcaption',
]);
const VOID = new Set(['br', 'hr', 'img', 'wbr']);
const RENAMED: Record<string, string> = { s: 'del', strike: 'del', center: 'div' };
const KEPT: Record<string, readonly string[]> = {
  a: ['href', 'title'], img: ['src', 'alt', 'title'], details: ['open'], td: ['colspan', 'rowspan', 'align'], th: ['colspan', 'rowspan', 'align'],
  ol: ['start'], abbr: ['title'], p: ['align'], div: ['align'], h1: ['align'], h2: ['align'], h3: ['align'], h4: ['align'], h5: ['align'], h6: ['align'],
};
// A README's `<p align="center">`; a picture's `<img width="152">` (pixels, or a percentage).
const ALIGN = /^(?:left|center|right|justify)$/i, IMAGE_SIZE = /^\d{1,4}%?$/;
const NUMERIC = new Set(['colspan', 'rowspan', 'start']);
const BLOCK_NODES = new Set(['paragraph', 'heading', 'list', 'table', 'blockquote', 'code', 'math', 'thematicBreak']);
const BLOCK_TAGS = new Set(['p', 'div', 'details', 'blockquote', 'pre', 'ul', 'ol', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'dl', 'figure']);

type Tag = { kind: 'open' | 'close' | 'void'; name: string; attributes: Record<string, string | true>; raw: string };
export type HtmlToken = Tag | { kind: 'text'; value: string } | { kind: 'comment' };

const TAG = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
/** The common character references, as a browser reads them in HTML text. */
export function decodeEntities(text: string) {
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,6});/gi, (match, name: string) => {
    if (name[0] !== '#') return NAMED[name.toLowerCase()] ?? match;
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : match;
  });
}

/** The tags, comments and text between them in a piece of HTML. */
export function htmlTokens(html: string): HtmlToken[] {
  const tokens: HtmlToken[] = [];
  let end = 0;
  for (const match of html.matchAll(TAG)) {
    if (match.index > end) tokens.push({ kind: 'text', value: html.slice(end, match.index) });
    end = match.index + match[0].length;
    if (match[0].startsWith('<!--')) { tokens.push({ kind: 'comment' }); continue; }
    const attributes: Record<string, string | true> = {};
    for (const [, key, double, single, bare] of match[3].matchAll(ATTRIBUTE)) attributes[key.toLowerCase()] = double ?? single ?? bare ?? true;
    const name = match[2].toLowerCase();
    tokens.push({ kind: match[1] ? 'close' : match[4] || VOID.has(name) ? 'void' : 'open', name, attributes, raw: match[0] });
  }
  if (end < html.length) tokens.push({ kind: 'text', value: html.slice(end) });
  return tokens;
}

/** The attributes kept on an element: the allowed ones, numbers where a number belongs. */
function kept(tag: Tag) {
  const properties: Record<string, string | number | boolean> = {};
  for (const key of KEPT[tag.name] ?? []) {
    const value = tag.attributes[key];
    if (value === undefined) continue;
    if (NUMERIC.has(key)) { if (typeof value === 'string' && /^\d{1,4}$/.test(value)) properties[key === 'colspan' ? 'colSpan' : key === 'rowspan' ? 'rowSpan' : key] = Number(value); }
    else if (key === 'align') { if (typeof value === 'string' && ALIGN.test(value)) properties.align = value.toLowerCase(); }
    else properties[key] = value === true ? true : decodeEntities(value);
  }
  return properties;
}
const literal = (tag: Tag): RootContent => ({ type: 'html', value: tag.raw });
const text = (value: string) => ({ type: 'text', value }) as RootContent;
const string = (value: string | true | undefined) => typeof value === 'string' ? decodeEntities(value) : undefined;

const isBlock = (node: RootContent) => BLOCK_NODES.has(node.type) || node.type === ('htmlElement' as never)
  && BLOCK_TAGS.has(String((node as { data?: { hName?: string } }).data?.hName));
/** The element a closed tag makes: Markdown's own nodes where there is one, so they look the same. */
function element(tag: Tag, children: RootContent[]): RootContent[] {
  const name = tag.name;
  if (name === 'b' || name === 'strong') return [{ type: 'strong', children } as RootContent];
  if (name === 'i' || name === 'em') return [{ type: 'emphasis', children } as RootContent];
  if (name === 'code' && children.every(child => child.type === 'text'))
    return [{ type: 'inlineCode', value: children.map(child => (child as { value: string }).value).join('') }];
  if (name === 'a') {
    const url = string(tag.attributes.href);
    return url ? [{ type: 'link', url, title: string(tag.attributes.title) ?? null, children } as RootContent] : children;
  }
  if (name === 'span') return children;
  // Rows written straight in a table go in a body, as a browser puts them.
  if (name === 'table' && children.some(child => (child as { data?: { hName?: string } }).data?.hName === 'tr'))
    children = children.reduce<RootContent[]>((rows, child) => {
      if ((child as { data?: { hName?: string } }).data?.hName !== 'tr') return [...rows, child];
      const last = rows.at(-1) as { data?: { hName?: string }; children?: RootContent[] } | undefined;
      if (last?.data?.hName === 'tbody' && (last as { lectern?: true }).lectern) { last.children!.push(child); return rows; }
      return [...rows, { type: 'htmlElement', lectern: true, data: { hName: 'tbody', hProperties: {} }, children: [child] } as never];
    }, []);
  // A paragraph cannot hold blocks: one around them is a plain box.
  const shown = name === 'p' && children.some(isBlock) ? 'div' : RENAMED[name] ?? name;
  return [{ type: 'htmlElement', data: { hName: shown, hProperties: name === 'center' ? { align: 'center' } : kept(tag) }, children } as never];
}
function voidElement(tag: Tag): RootContent[] | undefined {
  if (tag.name === 'br') return [{ type: 'break' }];
  if (tag.name === 'wbr') return [];
  if (tag.name === 'hr') return [{ type: 'thematicBreak' }];
  const url = tag.name === 'img' ? string(tag.attributes.src) : undefined;
  if (!url) return undefined;
  const size: Record<string, string> = {};
  for (const key of ['width', 'height']) {
    const value = string(tag.attributes[key])?.trim().replace(/px$/i, '');
    if (value && IMAGE_SIZE.test(value) && parseInt(value, 10) > 0) size[key] = value;
  }
  return [{ type: 'image', url, alt: string(tag.attributes.alt) ?? null, title: string(tag.attributes.title) ?? null,
    ...Object.keys(size).length && { data: { hProperties: size } } } as RootContent];
}

type Item = RootContent | HtmlToken;
const isToken = (item: Item): item is HtmlToken => 'kind' in item;
// Between the rows of a table or the items of a list, and between blocks, line breaks are layout only.
const NO_TEXT = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'ul', 'ol', 'dl', 'details']);
const CONTAINERS = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition']);
/** Matches the tags among a parent's children (Markdown between them included) into elements. */
function build(items: Item[], blocks: boolean): RootContent[] {
  const stack: { tag?: Tag; children: RootContent[] }[] = [{ children: [] }];
  const top = () => stack[stack.length - 1];
  for (const item of items) {
    if (!isToken(item)) { top().children.push(item); continue; }
    if (item.kind === 'comment') continue;
    if (item.kind === 'text') {
      const frame = top().tag?.name;
      if (!item.value.trim() && (frame ? NO_TEXT.has(frame) : blocks)) continue;
      if (item.value) top().children.push(text(decodeEntities(item.value)));
      continue;
    }
    if (item.kind === 'void' || VOID.has(item.name)) {
      top().children.push(...(item.kind !== 'close' && voidElement(item) || [literal(item)]));
      continue;
    }
    if (!PAIRED.has(item.name)) { top().children.push(literal(item)); continue; }
    if (item.kind === 'open') { stack.push({ tag: item, children: [] }); continue; }
    let at = stack.length - 1;
    while (at > 0 && stack[at].tag?.name !== item.name) at--;
    if (at < 1) { top().children.push(literal(item)); continue; }
    // Tags left open inside it close with it, as a browser closes them.
    while (stack.length > at) { const frame = stack.pop()!; top().children.push(...element(frame.tag!, frame.children)); }
  }
  // Tags never closed are text, their content stays where it was.
  while (stack.length > 1) { const frame = stack.pop()!; top().children.push(literal(frame.tag!), ...frame.children); }
  return stack[0].children;
}
/** Whether a piece of HTML has anything this file shows differently: else it stays one piece, as written. */
const shown = (tokens: HtmlToken[]) => tokens.some(token => token.kind === 'comment'
  || token.kind !== 'text' && (PAIRED.has(token.name) || VOID.has(token.name)));
function convert(parent: Parent) {
  for (const child of parent.children) if ('children' in child) convert(child as Parent);
  if (!parent.children.some(child => child.type === 'html')) return;
  const items = parent.children.flatMap<Item>(child => {
    if (child.type !== 'html') return [child];
    const tokens = htmlTokens(child.value);
    return shown(tokens) ? tokens : [child];
  });
  parent.children = build(items, CONTAINERS.has(parent.type)) as never;
}
/** The remark plugin: run after the reply's other fix-ups (replySyntax). */
export function replyHtml() {
  return (tree: Root) => { convert(tree); };
}
