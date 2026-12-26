/**
 * Zero-dependency Mermaid flowchart parser (`flowchart TD/LR/...` and `graph TD/LR/...`).
 * Handles standard Mermaid node shapes, arrow/line styles, pipe and inline edge labels,
 * chained and `&`-grouped edges, subgraphs, `style` / `classDef` / `class` / `:::class`,
 * CJK labels and `<br>` line breaks. Unsafe CSS values and `click` scripts are ignored.
 */

export type FlowchartDirection = 'TD' | 'TB' | 'BT' | 'LR' | 'RL';
export type NodeShape =
  | 'rect'
  | 'rounded'
  | 'stadium'
  | 'subroutine'
  | 'cylinder'
  | 'circle'
  | 'doubleCircle'
  | 'diamond'
  | 'hexagon'
  | 'parallelogram'
  | 'parallelogramAlt'
  | 'trapezoid'
  | 'trapezoidAlt'
  | 'asymmetric';

export type EdgeLineStyle = 'solid' | 'dotted' | 'thick' | 'invisible';
export type EdgeEndKind = 'arrow' | 'open' | 'circle' | 'cross';

export interface NodeStyle {
  fill?: string;
  stroke?: string;
  color?: string;
  strokeWidth?: number;
  strokeDasharray?: string;
}

export interface FlowchartNode {
  id: string;
  label: string;
  shape: NodeShape;
  classes: string[];
  style: NodeStyle;
  subgraphId?: string;
}

export interface FlowchartEdge {
  from: string;
  to: string;
  label?: string;
  line: EdgeLineStyle;
  start: EdgeEndKind;
  end: EdgeEndKind;
}

export interface FlowchartSubgraph {
  id: string;
  title: string;
  parentId?: string;
  nodeIds: string[];
  style: NodeStyle;
}

export interface ParsedFlowchart {
  direction: FlowchartDirection;
  nodes: FlowchartNode[];
  edges: FlowchartEdge[];
  subgraphs: FlowchartSubgraph[];
}

const MAX_SOURCE_BYTES = 24_000;
const MAX_NODES = 150;
const MAX_EDGES = 320;

const SAFE_HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const SAFE_FUNC_COLOR = /^(?:rgba?|hsla?)\(\s*[\d.%+\-,\s/]+\)$/i;
const SAFE_NAMED_COLOR = /^[a-z]{3,20}$/i;
const SAFE_DASHARRAY = /^[\d.,\s]{1,32}$/;

export function sanitizeColor(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const value = raw.trim();
  if (value.toLowerCase() === 'none' || value.toLowerCase() === 'transparent') return value.toLowerCase();
  if (SAFE_HEX.test(value) || SAFE_FUNC_COLOR.test(value) || SAFE_NAMED_COLOR.test(value)) return value;
  return undefined;
}

/** WCAG relative luminance for hex colors (0 = black, 1 = white); undefined for non-hex values. */
export function hexLuminance(color: string): number | undefined {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(color.trim());
  if (!m) return undefined;
  const hex = m[1].length === 3 ? m[1].split('').map(c => c + c).join('') : m[1];
  const channel = (at: number) => {
    const v = parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

/** High-contrast foreground for an explicit fill color when the author did not specify `color`. */
export function contrastInkForFill(fill: string | undefined): string | undefined {
  if (!fill) return undefined;
  const lum = hexLuminance(fill);
  if (lum === undefined) return undefined;
  return lum > 0.42 ? '#18181b' : '#f8fafc';
}

function parseStyleProps(spec: string): NodeStyle {
  const out: NodeStyle = {};
  for (const part of spec.split(',')) {
    const colon = part.indexOf(':');
    if (colon < 0) continue;
    const key = part.slice(0, colon).trim().toLowerCase();
    const val = part.slice(colon + 1).trim();
    if (key === 'fill') { const c = sanitizeColor(val); if (c) out.fill = c; }
    else if (key === 'stroke') { const c = sanitizeColor(val); if (c) out.stroke = c; }
    else if (key === 'color') { const c = sanitizeColor(val); if (c) out.color = c; }
    else if (key === 'stroke-width') {
      const n = Number.parseFloat(val);
      if (Number.isFinite(n) && n >= 0 && n <= 12) out.strokeWidth = n;
    } else if (key === 'stroke-dasharray' && SAFE_DASHARRAY.test(val)) {
      out.strokeDasharray = val;
    }
  }
  return out;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function cleanLabel(raw: string): string {
  let text = raw.trim();
  if (text.length >= 4 && text.startsWith('"`') && text.endsWith('`"')) text = text.slice(2, -2);
  else if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1).replace(/\\"/g, '"');
  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\\n/g, '\n')
    .replace(/#quot;/gi, '"')
    .replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,6});/gi, (m, name: string) => {
      if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? m;
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : m;
    });
  return text.split('\n').map(line => line.trim()).join('\n').trim();
}

/** Strip Mermaid `%%` comments outside quotes, and split lines / top-level semicolons. */
function splitStatements(source: string): string[] {
  let body = source.replace(/\r\n?/g, '\n');
  // Strip optional YAML frontmatter (`---\n...\n---`).
  const fm = /^---\n[\s\S]*?\n---\n/.exec(body);
  if (fm) body = body.slice(fm[0].length);
  const statements: string[] = [];
  for (const rawLine of body.split('\n')) {
    let line = '';
    let inQuote = false;
    for (let i = 0; i < rawLine.length; i++) {
      const ch = rawLine[i];
      if (ch === '"' && rawLine[i - 1] !== '\\') inQuote = !inQuote;
      if (!inQuote && ch === '%' && rawLine[i + 1] === '%') break;
      line += ch;
    }
    // Split on `;` outside quotes and shape delimiters (`[...]`, `(...)`, `{...}`, `|...|`).
    let cur = '', depth = 0, pipe = false;
    inQuote = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"' && line[i - 1] !== '\\') inQuote = !inQuote;
      else if (!inQuote) {
        if (ch === '[' || ch === '(' || ch === '{') depth++;
        else if ((ch === ']' || ch === ')' || ch === '}') && depth > 0) depth--;
        else if (ch === '|' && depth === 0) pipe = !pipe;
        else if (ch === ';' && depth === 0 && !pipe) {
          if (cur.trim()) statements.push(cur.trim());
          cur = '';
          continue;
        }
      }
      cur += ch;
    }
    if (cur.trim()) statements.push(cur.trim());
  }
  return statements;
}

const SHAPE_DELIMS: ReadonlyArray<{ open: string; close: string; shape: NodeShape }> = [
  { open: '(((', close: ')))', shape: 'doubleCircle' },
  { open: '([', close: '])', shape: 'stadium' },
  { open: '[[', close: ']]', shape: 'subroutine' },
  { open: '[(', close: ')]', shape: 'cylinder' },
  { open: '((', close: '))', shape: 'circle' },
  { open: '{{', close: '}}', shape: 'hexagon' },
  { open: '[/', close: '/]', shape: 'parallelogram' },
  { open: '[\\', close: '\\]', shape: 'parallelogramAlt' },
  { open: '[/', close: '\\]', shape: 'trapezoid' },
  { open: '[\\', close: '/]', shape: 'trapezoidAlt' },
  { open: '[', close: ']', shape: 'rect' },
  { open: '(', close: ')', shape: 'rounded' },
  { open: '{', close: '}', shape: 'diamond' },
  { open: '>', close: ']', shape: 'asymmetric' },
];

interface ParsedNodeRef {
  id: string;
  label?: string;
  shape?: NodeShape;
  inlineClass?: string;
  next: number;
}

function skipWs(s: string, i: number): number {
  while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
  return i;
}

function looksLikeEdgeStart(s: string, i: number): boolean {
  const rest = s.slice(i);
  return /^(?:<--|<-\.|<==|o--|x--|--[->ox\s]|-\.|==[=>\s]|~~~)/.test(rest);
}

/** Read a node ID (optionally followed by a shape+label and/or `:::className`). */
function readNodeRef(s: string, start: number): ParsedNodeRef | null {
  let i = skipWs(s, start);
  if (i >= s.length) return null;
  const idStart = i;
  while (i < s.length) {
    const ch = s[i];
    if (ch === ' ' || ch === '\t' || ch === '&' || ch === '[' || ch === '(' || ch === '{' || ch === '>' || ch === '|' || ch === ':') break;
    if (i > idStart && looksLikeEdgeStart(s, i)) break;
    if (!/[A-Za-z0-9_.\-\u00a0-\uffff]/.test(ch)) break;
    i++;
  }
  const id = s.slice(idStart, i);
  if (!id) return null;

  let label: string | undefined;
  let shape: NodeShape | undefined;
  // Shared-open quad shapes: `[/...` may close with `/]` (parallelogram) or `\]` (trapezoid),
  // and `[\...` may close with `\]` (parallelogramAlt) or `/]` (trapezoidAlt); pick whichever closes first.
  const quadClose = (open: string, innerStart: number): { close: string; shape: NodeShape; at: number } | null => {
    const candidates: ReadonlyArray<{ close: string; shape: NodeShape }> = open === '[/'
      ? [{ close: '/]', shape: 'parallelogram' }, { close: '\\]', shape: 'trapezoid' }]
      : [{ close: '\\]', shape: 'parallelogramAlt' }, { close: '/]', shape: 'trapezoidAlt' }];
    let best: { close: string; shape: NodeShape; at: number } | null = null;
    for (const c of candidates) {
      let nest = 0;
      for (let k = innerStart; k < s.length; k++) {
        if (nest === 0 && s.startsWith(c.close, k)) {
          if (!best || k < best.at) best = { ...c, at: k };
          break;
        }
        if (s[k] === '[') nest++;
        else if (s[k] === ']' && nest > 0) nest--;
      }
    }
    return best;
  };
  for (const delim of SHAPE_DELIMS) {
    if (!s.startsWith(delim.open, i)) continue;
    const innerStart = i + delim.open.length;
    let j = innerStart;
    if (s.startsWith('"`', j)) {
      const endQuote = s.indexOf('`"', j + 2);
      if (endQuote >= 0 && s.startsWith(delim.close, endQuote + 2)) {
        label = cleanLabel(s.slice(j, endQuote + 2));
        shape = delim.shape;
        i = endQuote + 2 + delim.close.length;
        break;
      }
    } else if (s[j] === '"') {
      j++;
      while (j < s.length && !(s[j] === '"' && s[j - 1] !== '\\')) j++;
      if (j < s.length && s.startsWith(delim.close, j + 1)) {
        label = cleanLabel(s.slice(innerStart, j + 1));
        shape = delim.shape;
        i = j + 1 + delim.close.length;
        break;
      }
    }
    if (delim.open === '[/' || delim.open === '[\\') {
      const matched = quadClose(delim.open, innerStart);
      if (matched) {
        label = cleanLabel(s.slice(innerStart, matched.at));
        shape = matched.shape;
        i = matched.at + matched.close.length;
      }
      break;
    }
    // Unquoted label: match closing delimiter while respecting nested () / [] / {} pairs.
    const openCh = delim.open[0];
    const closeCh = delim.close[delim.close.length - 1];
    const pairable = openCh === '[' || openCh === '(' || openCh === '{';
    let nest = 0, found = -1;
    for (let k = innerStart; k < s.length; k++) {
      if (nest === 0 && s.startsWith(delim.close, k)) { found = k; break; }
      if (pairable && s[k] === openCh) nest++;
      else if (pairable && s[k] === closeCh && nest > 0) nest--;
    }
    if (found >= 0) {
      label = cleanLabel(s.slice(innerStart, found));
      shape = delim.shape;
      i = found + delim.close.length;
      break;
    }
  }

  let inlineClass: string | undefined;
  if (s.startsWith(':::', i)) {
    const clsStart = i + 3;
    let k = clsStart;
    while (k < s.length && /[A-Za-z0-9_-]/.test(s[k])) k++;
    if (k > clsStart) { inlineClass = s.slice(clsStart, k); i = k; }
  }
  return { id, label, shape, inlineClass, next: i };
}

interface ParsedEdgeOp {
  line: EdgeLineStyle;
  start: EdgeEndKind;
  end: EdgeEndKind;
  label?: string;
  next: number;
}

function readPipeLabel(s: string, start: number): { label: string; next: number } | null {
  const i = skipWs(s, start);
  if (s[i] !== '|') return null;
  let j = i + 1, inQuote = false;
  while (j < s.length) {
    if (s[j] === '"' && s[j - 1] !== '\\') inQuote = !inQuote;
    else if (!inQuote && s[j] === '|') {
      return { label: cleanLabel(s.slice(i + 1, j)), next: j + 1 };
    }
    j++;
  }
  return null;
}

/** Read an edge operator (`-->`, `-. label .->`, `-- text -->`, `==>` + optional `|label|`). */
function readEdgeOp(s: string, start: number): ParsedEdgeOp | null {
  const i = skipWs(s, start);
  const rest = s.slice(i);
  if (!rest) return null;

  // 1. Invisible link: ~~~
  let m = /^~~~+/.exec(rest);
  if (m) return { line: 'invisible', start: 'open', end: 'open', next: i + m[0].length };

  // 2. Dotted with inline label: -. text .-> or -. text .-
  m = /^-\.\s*((?:[^.\n]|\.(?!->|-))+?)\s*\.->/.exec(rest);
  if (m) return { line: 'dotted', start: 'open', end: 'arrow', label: cleanLabel(m[1]), next: i + m[0].length };
  m = /^-\.\s*((?:[^.\n]|\.(?!-))+?)\s*\.-(?![.>])/.exec(rest);
  if (m) return { line: 'dotted', start: 'open', end: 'open', label: cleanLabel(m[1]), next: i + m[0].length };

  // 3. Plain dotted arrows/lines: <-.->, -.->, -..->, -.-, -..-
  m = /^(<)?-\.+-*(>)?/.exec(rest);
  if (m && (m[0].length >= 3)) {
    const startKind: EdgeEndKind = m[1] ? 'arrow' : 'open';
    const endKind: EdgeEndKind = m[2] ? 'arrow' : 'open';
    let next = i + m[0].length;
    const pipe = readPipeLabel(s, next);
    if (pipe) next = pipe.next;
    return { line: 'dotted', start: startKind, end: endKind, label: pipe?.label, next };
  }

  // 4. Thick with inline label: == text ==> or == text ===
  m = /^==+\s+((?:[^=\n]|=(?!=))+?)\s+==+(>|=)/.exec(rest);
  if (m) return { line: 'thick', start: 'open', end: m[2] === '>' ? 'arrow' : 'open', label: cleanLabel(m[1]), next: i + m[0].length };

  // 5. Plain thick: <==>, ==>, ===>, ===
  m = /^(<)?==+(>)?/.exec(rest);
  if (m && (m[2] || m[0].length >= 3)) {
    let next = i + m[0].length;
    const pipe = readPipeLabel(s, next);
    if (pipe) next = pipe.next;
    return { line: 'thick', start: m[1] ? 'arrow' : 'open', end: m[2] ? 'arrow' : 'open', label: pipe?.label, next };
  }

  // 6. Solid with inline label: -- text --> / -- text --- / -- text --o / -- text --x
  m = /^--\s+((?:[^-\n]|-(?!-))+?)\s+--+(>|-|o|x)/.exec(rest);
  if (m) {
    const endKind: EdgeEndKind = m[2] === '>' ? 'arrow' : m[2] === 'o' ? 'circle' : m[2] === 'x' ? 'cross' : 'open';
    return { line: 'solid', start: 'open', end: endKind, label: cleanLabel(m[1]), next: i + m[0].length };
  }

  // 7. Plain solid: <-->, -->, --->, ---, --o, --x, o--o, x--x
  m = /^([<ox])?--+([>ox])?/.exec(rest);
  if (m && (m[2] || m[0].length >= 3)) {
    const mapEnd = (ch: string | undefined): EdgeEndKind => ch === '<' || ch === '>' ? 'arrow' : ch === 'o' ? 'circle' : ch === 'x' ? 'cross' : 'open';
    let next = i + m[0].length;
    const pipe = readPipeLabel(s, next);
    if (pipe) next = pipe.next;
    return { line: 'solid', start: mapEnd(m[1]), end: mapEnd(m[2]), label: pipe?.label, next };
  }

  return null;
}

/** True when a fenced code block language (`mermaid` / `flowchart`) could hold a flowchart. */
export function isFlowchartLanguage(lang: string | undefined): boolean {
  const key = (lang ?? '').trim().toLowerCase();
  return key === 'mermaid' || key === 'flowchart';
}

/** Parse a Mermaid flowchart/graph definition, or return null if unsupported/incomplete/invalid. */
export function parseFlowchart(source: string, language?: string): ParsedFlowchart | null {
  if (!source || source.length > MAX_SOURCE_BYTES) return null;
  const statements = splitStatements(source);
  if (!statements.length) return null;

  let direction: FlowchartDirection = 'TD';
  let startIdx = 0;
  const header = /^(?:flowchart|graph)(?:\s+(TD|TB|BT|LR|RL))?$/i.exec(statements[0]);
  if (header) {
    direction = ((header[1] ?? 'TD').toUpperCase() as FlowchartDirection);
    startIdx = 1;
  } else if ((language ?? '').trim().toLowerCase() === 'flowchart') {
    // Allow ```flowchart without an explicit `flowchart TD` header if it contains Mermaid edges.
    if (!statements.some(stmt => /(?:-->|-.->|==>|\s---\s)/.test(stmt))) return null;
  } else {
    return null;
  }

  const nodeMap = new Map<string, FlowchartNode>();
  const edges: FlowchartEdge[] = [];
  const subgraphs: FlowchartSubgraph[] = [];
  const subgraphMap = new Map<string, FlowchartSubgraph>();
  const subgraphStack: FlowchartSubgraph[] = [];
  const classDefs = new Map<string, NodeStyle>();
  const pendingStyles: Array<{ ids: string[]; style: NodeStyle }> = [];
  const pendingClasses: Array<{ ids: string[]; cls: string }> = [];

  const ensureNode = (ref: ParsedNodeRef): FlowchartNode => {
    let node = nodeMap.get(ref.id);
    const activeSub = subgraphStack.at(-1);
    if (!node) {
      node = {
        id: ref.id,
        label: ref.label ?? ref.id,
        shape: ref.shape ?? 'rect',
        classes: [],
        style: {},
        ...(activeSub && { subgraphId: activeSub.id }),
      };
      nodeMap.set(ref.id, node);
      if (activeSub && !activeSub.nodeIds.includes(node.id)) activeSub.nodeIds.push(node.id);
    } else {
      if (ref.label !== undefined) node.label = ref.label;
      if (ref.shape !== undefined) node.shape = ref.shape;
      if (activeSub && !node.subgraphId) {
        node.subgraphId = activeSub.id;
        if (!activeSub.nodeIds.includes(node.id)) activeSub.nodeIds.push(node.id);
      }
    }
    if (ref.inlineClass && !node.classes.includes(ref.inlineClass)) node.classes.push(ref.inlineClass);
    return node;
  };

  let autoSubId = 1;
  for (let idx = startIdx; idx < statements.length; idx++) {
    const stmt = statements[idx];
    if (!stmt) continue;

    // `end` closes the innermost subgraph.
    if (/^end$/i.test(stmt)) {
      if (subgraphStack.length) subgraphStack.pop();
      continue;
    }

    // `subgraph id [Title]` or `subgraph "Title"` or `subgraph Title`
    const subMatch = /^subgraph(?:\s+(.+))?$/i.exec(stmt);
    if (subMatch) {
      const rest = (subMatch[1] ?? '').trim();
      let id = `subgraph_${autoSubId++}`;
      let title = '';
      const bracketed = /^([A-Za-z0-9_.-]+)\s*\[(.+)\]$/.exec(rest);
      if (bracketed) { id = bracketed[1]; title = cleanLabel(bracketed[2]); }
      else if (rest.startsWith('"') && rest.endsWith('"')) { title = cleanLabel(rest); }
      else if (rest) {
        id = /^[A-Za-z0-9_.-]+$/.test(rest) ? rest : id;
        title = cleanLabel(rest);
      }
      const parent = subgraphStack.at(-1);
      const sub: FlowchartSubgraph = { id, title, ...(parent && { parentId: parent.id }), nodeIds: [], style: {} };
      subgraphs.push(sub);
      subgraphMap.set(id, sub);
      subgraphStack.push(sub);
      continue;
    }

    // `direction TD|TB|BT|LR|RL`
    const dirMatch = /^direction\s+(TD|TB|BT|LR|RL)$/i.exec(stmt);
    if (dirMatch) {
      if (subgraphStack.length === 0) direction = dirMatch[1].toUpperCase() as FlowchartDirection;
      continue;
    }

    // `style A,B fill:#...,stroke:#...`
    const styleMatch = /^style\s+([^\s]+)\s+(.+)$/i.exec(stmt);
    if (styleMatch) {
      pendingStyles.push({ ids: styleMatch[1].split(',').map(s => s.trim()).filter(Boolean), style: parseStyleProps(styleMatch[2]) });
      continue;
    }

    // `classDef name fill:#...,stroke:#...`
    const classDefMatch = /^classDef\s+([A-Za-z0-9_-]+)\s+(.+)$/i.exec(stmt);
    if (classDefMatch) {
      classDefs.set(classDefMatch[1], parseStyleProps(classDefMatch[2]));
      continue;
    }

    // `class A,B className`
    const classMatch = /^class\s+([^\s]+)\s+([A-Za-z0-9_-]+)$/i.exec(stmt);
    if (classMatch) {
      pendingClasses.push({ ids: classMatch[1].split(',').map(s => s.trim()).filter(Boolean), cls: classMatch[2] });
      continue;
    }

    // Ignore non-structural Mermaid directives safely (`linkStyle`, `click`, `accTitle`, `accDescr`).
    if (/^(?:linkStyle|click|accTitle|accDescr)\b/i.test(stmt)) continue;

    // Parse node / chained edge expression: `group (edgeOp group)*` where `group = node (& node)*`.
    let pos = 0;
    const readGroup = (): ParsedNodeRef[] | null => {
      const group: ParsedNodeRef[] = [];
      const first = readNodeRef(stmt, pos);
      if (!first) return null;
      group.push(first);
      pos = first.next;
      while (true) {
        const after = skipWs(stmt, pos);
        if (stmt[after] !== '&') break;
        const nextNode = readNodeRef(stmt, after + 1);
        if (!nextNode) return null;
        group.push(nextNode);
        pos = nextNode.next;
      }
      return group;
    };

    let left = readGroup();
    if (!left) return null;
    for (const ref of left) ensureNode(ref);

    while (true) {
      const after = skipWs(stmt, pos);
      if (after >= stmt.length) break;
      const op = readEdgeOp(stmt, after);
      if (!op) return null;
      pos = op.next;
      const right = readGroup();
      if (!right) return null;
      for (const ref of right) ensureNode(ref);
      for (const src of left) {
        for (const dst of right) {
          edges.push({ from: src.id, to: dst.id, ...(op.label && { label: op.label }), line: op.line, start: op.start, end: op.end });
          if (edges.length > MAX_EDGES) return null;
        }
      }
      left = right;
    }
    if (nodeMap.size > MAX_NODES) return null;
  }

  // Unclosed subgraph (e.g. still streaming): fall back cleanly until complete.
  if (subgraphStack.length > 0) return null;
  // Require at least 1 node, and either an edge or an explicitly shaped node so prose isn't misread.
  const nodes = [...nodeMap.values()];
  if (!nodes.length) return null;
  if (!edges.length && !nodes.some(n => n.label !== n.id || n.shape !== 'rect')) return null;

  // Apply class assignments & styles (classDef first, then explicit `style` overrides).
  for (const { ids, cls } of pendingClasses) {
    for (const id of ids) {
      const node = nodeMap.get(id);
      if (node && !node.classes.includes(cls)) node.classes.push(cls);
    }
  }
  for (const node of nodes) {
    let merged: NodeStyle = {};
    for (const cls of node.classes) {
      const def = classDefs.get(cls);
      if (def) merged = { ...merged, ...def };
    }
    node.style = { ...merged, ...node.style };
  }
  for (const { ids, style } of pendingStyles) {
    for (const id of ids) {
      const node = nodeMap.get(id);
      if (node) node.style = { ...node.style, ...style };
      const sub = subgraphMap.get(id);
      if (sub) sub.style = { ...sub.style, ...style };
    }
  }

  // Keep only non-empty subgraphs.
  const usedSubgraphs = subgraphs.filter(sub => sub.nodeIds.length > 0);
  return { direction, nodes, edges, subgraphs: usedSubgraphs };
}
