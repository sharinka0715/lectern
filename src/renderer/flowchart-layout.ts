/**
 * Layered DAG layout and SVG path geometry for Mermaid flowcharts (Sugiyama-style).
 * Pure TypeScript with zero DOM dependency: CJK-aware text width measurement, DFS cycle
 * breaking, longest-path layering with source pull-down, virtual waypoints for multi-layer
 * edges, barycenter crossing minimization, subgraph bounding boxes, and cubic Bezier routing.
 */
import type {
  EdgeEndKind,
  EdgeLineStyle,
  FlowchartDirection,
  FlowchartNode,
  FlowchartSubgraph,
  NodeShape,
  NodeStyle,
  ParsedFlowchart,
} from './flowchart-parse';

export interface PositionedNode {
  id: string;
  labelLines: string[];
  shape: NodeShape;
  style: NodeStyle;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PositionedSubgraph {
  id: string;
  title: string;
  style: NodeStyle;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PositionedEdge {
  from: string;
  to: string;
  labelLines?: string[];
  labelBox?: { x: number; y: number; width: number; height: number };
  line: EdgeLineStyle;
  start: EdgeEndKind;
  end: EdgeEndKind;
  path: string;
}

export interface FlowchartLayout {
  width: number;
  height: number;
  nodes: PositionedNode[];
  edges: PositionedEdge[];
  subgraphs: PositionedSubgraph[];
}

const FONT_SIZE = 13.5;
const LINE_HEIGHT = 19;
const LABEL_FONT_SIZE = 12;
const LABEL_LINE_HEIGHT = 16;
const MAX_NODE_TEXT_W = 240;
const CANVAS_PAD = 24;

const WIDE_CHAR = /[\u1100-\u115f\u2e80-\u303e\u3040-\u33ff\u3400-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff00-\uff60\uffe0-\uffe6]/u;
const NARROW_CHAR = /[ilI1.,:;|!'` ]/;
const WIDE_ASCII = /[WMQGO@#%&]/;

function charWidth(ch: string, scale = 1): number {
  if (WIDE_CHAR.test(ch)) return 14.2 * scale;
  if (NARROW_CHAR.test(ch)) return 5.2 * scale;
  if (WIDE_ASCII.test(ch)) return 9.6 * scale;
  return 8.0 * scale;
}

function textWidth(line: string, scale = 1): number {
  let w = 0;
  for (const ch of line) w += charWidth(ch, scale);
  return w;
}

/** Soft-wrap long lines at spaces or CJK boundaries so nodes stay compact and legible. */
function wrapLines(text: string, maxW: number, scale = 1): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    if (!para) { out.push(''); continue; }
    if (textWidth(para, scale) <= maxW) { out.push(para); continue; }
    let cur = '', curW = 0, lastBreak = -1;
    const chars = [...para];
    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      const cw = charWidth(ch, scale);
      if (curW + cw > maxW && cur.length > 0) {
        if (lastBreak > 0) {
          out.push(cur.slice(0, lastBreak).trimEnd());
          const tail = cur.slice(lastBreak).trimStart() + ch;
          cur = tail;
          curW = textWidth(cur, scale);
          lastBreak = -1;
        } else {
          out.push(cur.trimEnd());
          cur = ch.trimStart();
          curW = textWidth(cur, scale);
          lastBreak = -1;
        }
        continue;
      }
      cur += ch;
      curW += cw;
      if (ch === ' ' || ch === '/' || ch === '、' || ch === '，' || WIDE_CHAR.test(ch)) lastBreak = cur.length;
    }
    if (cur.trim()) out.push(cur.trim());
  }
  return out.length ? out : [''];
}

function measureNode(node: FlowchartNode): { lines: string[]; width: number; height: number } {
  const maxW = node.shape === 'diamond' ? 190 : node.shape === 'circle' || node.shape === 'doubleCircle' ? 140 : MAX_NODE_TEXT_W;
  const lines = wrapLines(node.label || node.id, maxW, FONT_SIZE / 13.5);
  const contentW = Math.max(24, ...lines.map(l => textWidth(l, FONT_SIZE / 13.5)));
  const contentH = lines.length * LINE_HEIGHT;
  switch (node.shape) {
    case 'diamond': {
      // Inscribed rectangle inside a rhombus of size (W, H) satisfies w/W + h/H <= 1.
      const w = Math.max(108, Math.ceil(contentW * 1.48 + 38));
      const h = Math.max(66, Math.ceil(contentH * 1.65 + 30));
      return { lines, width: w, height: h };
    }
    case 'circle':
    case 'doubleCircle': {
      const d = Math.max(58, Math.ceil(Math.hypot(contentW, contentH) + (node.shape === 'doubleCircle' ? 30 : 22)));
      return { lines, width: d, height: d };
    }
    case 'cylinder':
      return { lines, width: Math.max(88, Math.ceil(contentW + 38)), height: Math.max(54, Math.ceil(contentH + 34)) };
    case 'hexagon':
    case 'parallelogram':
    case 'parallelogramAlt':
    case 'trapezoid':
    case 'trapezoidAlt':
    case 'asymmetric':
      return { lines, width: Math.max(96, Math.ceil(contentW + 52)), height: Math.max(42, Math.ceil(contentH + 22)) };
    case 'stadium':
      return { lines, width: Math.max(92, Math.ceil(contentW + 46)), height: Math.max(42, Math.ceil(contentH + 22)) };
    case 'subroutine':
      return { lines, width: Math.max(96, Math.ceil(contentW + 50)), height: Math.max(42, Math.ceil(contentH + 22)) };
    default:
      return { lines, width: Math.max(84, Math.ceil(contentW + 38)), height: Math.max(42, Math.ceil(contentH + 22)) };
  }
}

function measureEdgeLabel(label: string): { lines: string[]; width: number; height: number } {
  const scale = LABEL_FONT_SIZE / 13.5;
  const lines = wrapLines(label, 160, scale);
  const w = Math.max(22, ...lines.map(l => textWidth(l, scale))) + 14;
  const h = lines.length * LABEL_LINE_HEIGHT + 6;
  return { lines, width: Math.ceil(w), height: Math.ceil(h) };
}

interface InternalEdge {
  index: number;
  origFrom: string;
  origTo: string;
  from: string;
  to: string;
  reversed: boolean;
  selfLoop: boolean;
  label?: string;
  labelMetrics?: { lines: string[]; width: number; height: number };
  line: EdgeLineStyle;
  start: EdgeEndKind;
  end: EdgeEndKind;
}

interface LayoutItem {
  id: string;
  virtual: boolean;
  rank: number;
  order: number;
  width: number;
  height: number;
  cx: number;
  cy: number;
  subgraphId?: string;
  edgeIndex?: number;
}

/** Exact boundary point of a node shape in the direction `(dx, dy)` from its center. */
function boundaryPoint(node: PositionedNode, targetX: number, targetY: number, portOffset = 0, horizontal = false): { x: number; y: number } {
  const cx = node.x + node.width / 2;
  const cy = node.y + node.height / 2;
  const hw = node.width / 2;
  const hh = node.height / 2;
  const dx = targetX - cx;
  const dy = targetY - cy;

  // Apply gentle port spread perpendicular to primary flow so sibling arrows separate cleanly.
  const ox = horizontal ? 0 : Math.max(-hw * 0.55, Math.min(hw * 0.55, portOffset));
  const oy = horizontal ? Math.max(-hh * 0.55, Math.min(hh * 0.55, portOffset)) : 0;

  if (node.shape === 'diamond') {
    const adx = Math.abs(dx) || 1e-4;
    const ady = Math.abs(dy) || 1e-4;
    // If predominantly vertical/horizontal, snap nicely near apex unless strongly angled.
    const t = 1 / (adx / hw + ady / hh);
    return { x: cx + dx * t, y: cy + dy * t };
  }
  if (node.shape === 'circle' || node.shape === 'doubleCircle') {
    const len = Math.hypot(dx, dy) || 1;
    return { x: cx + (dx / len) * hw, y: cy + (dy / len) * hh };
  }

  // Rectangle / stadium / rounded / etc.
  if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) return { x: cx, y: cy + hh };
  const tx = Math.abs(dx) > 1e-4 ? hw / Math.abs(dx) : Infinity;
  const ty = Math.abs(dy) > 1e-4 ? hh / Math.abs(dy) : Infinity;
  if (ty <= tx) {
    const px = cx + ox;
    const clampedX = Math.max(node.x + 8, Math.min(node.x + node.width - 8, px + (dx * ty - ox) * 0.35));
    return { x: clampedX, y: cy + Math.sign(dy || 1) * hh };
  }
  const py = cy + oy;
  const clampedY = Math.max(node.y + 8, Math.min(node.y + node.height - 8, py + (dy * tx - oy) * 0.35));
  return { x: cx + Math.sign(dx || 1) * hw, y: clampedY };
}

/** Smooth cubic SVG path through a list of points, returning the curve path and visual midpoint. */
function buildSpline(pts: Array<{ x: number; y: number }>, horizontal: boolean): { path: string; mid: { x: number; y: number } } {
  const f = (n: number) => Math.round(n * 10) / 10;
  if (pts.length === 2) {
    const [a, b] = pts;
    if (horizontal) {
      const dx = (b.x - a.x) * 0.45;
      const c1 = { x: a.x + dx, y: a.y }, c2 = { x: b.x - dx, y: b.y };
      const mid = { x: 0.125 * a.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * b.x, y: 0.125 * a.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * b.y };
      return { path: `M ${f(a.x)} ${f(a.y)} C ${f(c1.x)} ${f(c1.y)}, ${f(c2.x)} ${f(c2.y)}, ${f(b.x)} ${f(b.y)}`, mid };
    }
    const dy = (b.y - a.y) * 0.45;
    const c1 = { x: a.x, y: a.y + dy }, c2 = { x: b.x, y: b.y - dy };
    const mid = { x: 0.125 * a.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * b.x, y: 0.125 * a.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * b.y };
    return { path: `M ${f(a.x)} ${f(a.y)} C ${f(c1.x)} ${f(c1.y)}, ${f(c2.x)} ${f(c2.y)}, ${f(b.x)} ${f(b.y)}`, mid };
  }
  // Multi-segment smooth quadratic/Catmull-like polyline with rounded joints.
  let d = `M ${f(pts[0].x)} ${f(pts[0].y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1], curr = pts[i], next = pts[i + 1];
    const r = Math.min(18, Math.hypot(curr.x - prev.x, curr.y - prev.y) * 0.4, Math.hypot(next.x - curr.x, next.y - curr.y) * 0.4);
    const len1 = Math.hypot(curr.x - prev.x, curr.y - prev.y) || 1;
    const len2 = Math.hypot(next.x - curr.x, next.y - curr.y) || 1;
    const pIn = { x: curr.x - ((curr.x - prev.x) / len1) * r, y: curr.y - ((curr.y - prev.y) / len1) * r };
    const pOut = { x: curr.x + ((next.x - curr.x) / len2) * r, y: curr.y + ((next.y - curr.y) / len2) * r };
    d += ` L ${f(pIn.x)} ${f(pIn.y)} Q ${f(curr.x)} ${f(curr.y)} ${f(pOut.x)} ${f(pOut.y)}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${f(last.x)} ${f(last.y)}`;
  const midIdx = Math.floor(pts.length / 2);
  const mid = pts.length % 2 === 1
    ? pts[midIdx]
    : { x: (pts[midIdx - 1].x + pts[midIdx].x) / 2, y: (pts[midIdx - 1].y + pts[midIdx].y) / 2 };
  return { path: d, mid };
}

export function layoutFlowchart(parsed: ParsedFlowchart): FlowchartLayout {
  const dir: FlowchartDirection = parsed.direction;
  const horizontal = dir === 'LR' || dir === 'RL';
  const flipped = dir === 'BT' || dir === 'RL';

  const nodeById = new Map(parsed.nodes.map(n => [n.id, n]));
  const measured = new Map(parsed.nodes.map(n => [n.id, measureNode(n)]));

  // 1. Cycle breaking via DFS (back-edges reversed for layering, rendered as curved return arcs).
  const adjOrig = new Map<string, number[]>();
  const iEdges: InternalEdge[] = parsed.edges.map((e, index) => ({
    index,
    origFrom: e.from,
    origTo: e.to,
    from: e.from,
    to: e.to,
    reversed: false,
    selfLoop: e.from === e.to,
    label: e.label,
    labelMetrics: e.label ? measureEdgeLabel(e.label) : undefined,
    line: e.line,
    start: e.start,
    end: e.end,
  }));
  for (const n of parsed.nodes) adjOrig.set(n.id, []);
  for (const e of iEdges) if (!e.selfLoop) adjOrig.get(e.from)?.push(e.index);

  const state = new Map<string, 0 | 1 | 2>();
  const dfs = (u: string) => {
    state.set(u, 1);
    for (const ei of adjOrig.get(u) ?? []) {
      const e = iEdges[ei];
      const st = state.get(e.to) ?? 0;
      if (st === 1) {
        e.reversed = true;
        [e.from, e.to] = [e.to, e.from];
      } else if (st === 0) {
        dfs(e.to);
      }
    }
    state.set(u, 2);
  };
  for (const n of parsed.nodes) if ((state.get(n.id) ?? 0) === 0) dfs(n.id);

  // 2. Longest-path layering on the DAG.
  const dagOut = new Map<string, string[]>();
  const inDeg = new Map<string, number>();
  for (const n of parsed.nodes) { dagOut.set(n.id, []); inDeg.set(n.id, 0); }
  for (const e of iEdges) {
    if (e.selfLoop) continue;
    dagOut.get(e.from)!.push(e.to);
    inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
  }
  const rank = new Map<string, number>();
  const queue: string[] = [];
  for (const n of parsed.nodes) {
    rank.set(n.id, 0);
    if ((inDeg.get(n.id) ?? 0) === 0) queue.push(n.id);
  }
  const rem = new Map(inDeg);
  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    const ru = rank.get(u) ?? 0;
    for (const v of dagOut.get(u) ?? []) {
      if ((rank.get(v) ?? 0) < ru + 1) rank.set(v, ru + 1);
      const nextDeg = (rem.get(v) ?? 1) - 1;
      rem.set(v, nextDeg);
      if (nextDeg === 0) queue.push(v);
    }
  }
  // Pull secondary root nodes down close to their first target (e.g. side inputs joining mid-pipeline).
  for (const n of parsed.nodes) {
    if ((inDeg.get(n.id) ?? 0) > 0) continue;
    const outs = dagOut.get(n.id) ?? [];
    if (!outs.length) continue;
    const minTarget = Math.min(...outs.map(v => rank.get(v) ?? 0));
    if (minTarget > 1) rank.set(n.id, minTarget - 1);
  }

  // 3. Build layers and insert virtual waypoints for forward edges spanning > 1 rank.
  const items = new Map<string, LayoutItem>();
  for (const n of parsed.nodes) {
    const m = measured.get(n.id)!;
    items.set(n.id, { id: n.id, virtual: false, rank: rank.get(n.id) ?? 0, order: 0, width: m.width, height: m.height, cx: 0, cy: 0, subgraphId: n.subgraphId });
  }
  const edgeChains = new Map<number, string[]>();
  const segAdjOut = new Map<string, string[]>();
  const segAdjIn = new Map<string, string[]>();
  const addSeg = (a: string, b: string) => {
    if (!segAdjOut.has(a)) segAdjOut.set(a, []);
    if (!segAdjIn.has(b)) segAdjIn.set(b, []);
    segAdjOut.get(a)!.push(b);
    segAdjIn.get(b)!.push(a);
  };

  for (const e of iEdges) {
    if (e.selfLoop || e.reversed) continue;
    const rFrom = rank.get(e.from) ?? 0;
    const rTo = rank.get(e.to) ?? 0;
    const chain = [e.from];
    const midRank = Math.floor((rFrom + rTo) / 2);
    for (let r = rFrom + 1; r < rTo; r++) {
      const vid = `__v_${e.index}_${r}`;
      const hasLabelHere = r === midRank && e.labelMetrics;
      items.set(vid, {
        id: vid,
        virtual: true,
        rank: r,
        order: 0,
        width: hasLabelHere ? Math.min(110, e.labelMetrics!.width * 0.7) : 14,
        height: hasLabelHere ? e.labelMetrics!.height : 14,
        cx: 0,
        cy: 0,
        edgeIndex: e.index,
      });
      chain.push(vid);
    }
    chain.push(e.to);
    edgeChains.set(e.index, chain);
    for (let k = 0; k < chain.length - 1; k++) addSeg(chain[k], chain[k + 1]);
  }

  const maxRank = Math.max(0, ...[...items.values()].map(it => it.rank));
  const layers: LayoutItem[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const it of items.values()) layers[it.rank].push(it);
  layers.forEach(layer => layer.forEach((it, idx) => { it.order = idx; }));

  // 4. Crossing minimization (barycenter sweeps, keeping subgraph siblings cohesive).
  const barycenter = (it: LayoutItem, neighbors: string[] | undefined): number => {
    if (!neighbors?.length) return it.order;
    let sum = 0;
    for (const nid of neighbors) sum += items.get(nid)?.order ?? 0;
    return sum / neighbors.length;
  };
  for (let pass = 0; pass < 6; pass++) {
    const down = pass % 2 === 0;
    const start = down ? 1 : maxRank - 1;
    const end = down ? maxRank + 1 : -1;
    const step = down ? 1 : -1;
    for (let r = start; r !== end; r += step) {
      const layer = layers[r];
      const scores = new Map<string, number>();
      for (const it of layer) {
        scores.set(it.id, barycenter(it, down ? segAdjIn.get(it.id) : segAdjOut.get(it.id)));
      }
      // Subtle subgraph cohesion: pull members toward their subgraph's mean score.
      const subSums = new Map<string, { sum: number; count: number }>();
      for (const it of layer) {
        if (!it.subgraphId) continue;
        const entry = subSums.get(it.subgraphId) ?? { sum: 0, count: 0 };
        entry.sum += scores.get(it.id)!;
        entry.count++;
        subSums.set(it.subgraphId, entry);
      }
      layer.sort((a, b) => {
        const sa = scores.get(a.id)! + (a.subgraphId ? (subSums.get(a.subgraphId)!.sum / subSums.get(a.subgraphId)!.count - scores.get(a.id)!) * 0.35 : 0);
        const sb = scores.get(b.id)! + (b.subgraphId ? (subSums.get(b.subgraphId)!.sum / subSums.get(b.subgraphId)!.count - scores.get(b.id)!) * 0.35 : 0);
        return sa - sb || a.order - b.order;
      });
      layer.forEach((it, idx) => { it.order = idx; });
    }
  }

  // 5. Coordinate assignment along primary and cross axes.
  const primarySize = (it: LayoutItem) => horizontal ? it.width : it.height;
  const crossSize = (it: LayoutItem) => horizontal ? it.height : it.width;
  const crossGap = horizontal ? 32 : 34;
  const pairGap = (a: LayoutItem, b: LayoutItem) => crossGap + (a.subgraphId !== b.subgraphId && (a.subgraphId || b.subgraphId) ? 24 : 0);

  // Compute primary gap per layer pair (larger when edges between r and r+1 carry labels).
  const layerPrimaryGap = (r: number): number => {
    let extra = 0;
    for (const e of iEdges) {
      if (e.selfLoop || e.reversed || !e.labelMetrics) continue;
      const rf = rank.get(e.from) ?? 0, rt = rank.get(e.to) ?? 0;
      if (rf === r && rt === r + 1) {
        extra = Math.max(extra, horizontal ? e.labelMetrics.width + 18 : e.labelMetrics.height + 16);
      }
    }
    return Math.max(horizontal ? 64 : 52, extra + 26);
  };

  const layerPrimaryCenter: number[] = [];
  let cursorP = 0;
  for (let r = 0; r <= maxRank; r++) {
    const depth = Math.max(24, ...layers[r].map(primarySize));
    layerPrimaryCenter[r] = cursorP + depth / 2;
    cursorP += depth + (r < maxRank ? layerPrimaryGap(r) : 0);
  }

  // Initial centered cross positions.
  const layerSpan = (layer: LayoutItem[]) => {
    let total = 0;
    for (let i = 0; i < layer.length; i++) total += crossSize(layer[i]) + (i > 0 ? pairGap(layer[i - 1], layer[i]) : 0);
    return total;
  };
  const maxSpan = Math.max(...layers.map(layerSpan), 100);
  const crossCenter = new Map<string, number>();
  for (const layer of layers) {
    const span = layerSpan(layer);
    let c = (maxSpan - span) / 2;
    for (let i = 0; i < layer.length; i++) {
      const it = layer[i], sz = crossSize(it);
      crossCenter.set(it.id, c + sz / 2);
      c += sz + (i + 1 < layer.length ? pairGap(it, layer[i + 1]) : 0);
    }
  }

  // Iterative median/mean alignment along cross axis while keeping strict non-overlap.
  const relaxLayer = (layer: LayoutItem[], targetFn: (it: LayoutItem) => number | undefined) => {
    const desired = layer.map(it => targetFn(it) ?? crossCenter.get(it.id)!);
    // Forward pass: enforce minimum spacing from left to right.
    const pos = [...desired];
    for (let i = 1; i < layer.length; i++) {
      const minPos = pos[i - 1] + (crossSize(layer[i - 1]) + crossSize(layer[i])) / 2 + pairGap(layer[i - 1], layer[i]);
      if (pos[i] < minPos) pos[i] = minPos;
    }
    // Backward pass: pull back toward desired where slack allows.
    for (let i = layer.length - 2; i >= 0; i--) {
      const maxPos = pos[i + 1] - (crossSize(layer[i]) + crossSize(layer[i + 1])) / 2 - pairGap(layer[i], layer[i + 1]);
      if (pos[i] > maxPos) pos[i] = maxPos;
      else if (pos[i] < desired[i]) pos[i] = Math.min(desired[i], maxPos);
    }
    for (let i = 0; i < layer.length; i++) crossCenter.set(layer[i].id, pos[i]);
  };

  const weightedMean = (it: LayoutItem, ids: string[] | undefined): number | undefined => {
    if (!ids?.length) return undefined;
    let sum = 0, wSum = 0;
    for (const id of ids) {
      const other = items.get(id);
      const w = it.subgraphId && other?.subgraphId === it.subgraphId ? 2.5 : 1;
      sum += crossCenter.get(id)! * w;
      wSum += w;
    }
    return sum / wSum;
  };
  for (let iter = 0; iter < 4; iter++) {
    for (let r = 1; r <= maxRank; r++) relaxLayer(layers[r], it => weightedMean(it, segAdjIn.get(it.id)));
    for (let r = maxRank - 1; r >= 0; r--) relaxLayer(layers[r], it => weightedMean(it, segAdjOut.get(it.id)));
  }

  // Map (primary, cross) to (cx, cy), flipping primary for BT/RL.
  const totalP = cursorP;
  for (const it of items.values()) {
    const p = flipped ? totalP - layerPrimaryCenter[it.rank] : layerPrimaryCenter[it.rank];
    const c = crossCenter.get(it.id)!;
    it.cx = horizontal ? p : c;
    it.cy = horizontal ? c : p;
  }

  // Build positioned real nodes.
  const posNodeMap = new Map<string, PositionedNode>();
  const posNodes: PositionedNode[] = [];
  for (const n of parsed.nodes) {
    const it = items.get(n.id)!;
    const m = measured.get(n.id)!;
    const pn: PositionedNode = {
      id: n.id,
      labelLines: m.lines,
      shape: n.shape,
      style: n.style,
      x: it.cx - it.width / 2,
      y: it.cy - it.height / 2,
      width: it.width,
      height: it.height,
    };
    posNodeMap.set(n.id, pn);
    posNodes.push(pn);
  }

  // 6. Subgraph bounding boxes (innermost first so parent subgraphs enclose children).
  const subById = new Map<string, PositionedSubgraph>();
  const subgraphsInOrder: FlowchartSubgraph[] = [...parsed.subgraphs];
  const depthOf = (s: FlowchartSubgraph): number => {
    let d = 0, cur = s.parentId;
    while (cur && d < 16) { d++; cur = parsed.subgraphs.find(x => x.id === cur)?.parentId; }
    return d;
  };
  for (const sub of [...subgraphsInOrder].sort((a, b) => depthOf(b) - depthOf(a))) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const nid of sub.nodeIds) {
      const pn = posNodeMap.get(nid);
      if (!pn) continue;
      minX = Math.min(minX, pn.x);
      minY = Math.min(minY, pn.y);
      maxX = Math.max(maxX, pn.x + pn.width);
      maxY = Math.max(maxY, pn.y + pn.height);
    }
    for (const child of parsed.subgraphs) {
      if (child.parentId !== sub.id) continue;
      const box = subById.get(child.id);
      if (!box) continue;
      minX = Math.min(minX, box.x);
      minY = Math.min(minY, box.y);
      maxX = Math.max(maxX, box.x + box.width);
      maxY = Math.max(maxY, box.y + box.height);
    }
    if (!Number.isFinite(minX)) continue;
    const padX = 16, padTop = sub.title ? 34 : 16, padBot = 16;
    const minTitleW = sub.title ? textWidth(sub.title, LABEL_FONT_SIZE / 13.5) + 28 : 0;
    const width = Math.max(maxX - minX + padX * 2, minTitleW);
    subById.set(sub.id, { id: sub.id, title: sub.title, style: sub.style, x: minX - padX, y: minY - padTop, width, height: maxY - minY + padTop + padBot });
  }
  // Draw outer subgraphs before inner ones.
  const posSubgraphs = subgraphsInOrder.map(s => subById.get(s.id)).filter((s): s is PositionedSubgraph => !!s);

  // 7. Route edges (compute port offsets for sibling edges sharing a source or target).
  const outSiblings = new Map<string, number[]>();
  const inSiblings = new Map<string, number[]>();
  for (const e of iEdges) {
    if (e.selfLoop || e.reversed) continue;
    if (!outSiblings.has(e.from)) outSiblings.set(e.from, []);
    if (!inSiblings.has(e.to)) inSiblings.set(e.to, []);
    outSiblings.get(e.from)!.push(e.index);
    inSiblings.get(e.to)!.push(e.index);
  }
  const sortByOtherCross = (list: number[], pickOther: (e: InternalEdge) => string) => {
    list.sort((a, b) => (crossCenter.get(pickOther(iEdges[a])) ?? 0) - (crossCenter.get(pickOther(iEdges[b])) ?? 0));
  };
  for (const list of outSiblings.values()) sortByOtherCross(list, e => edgeChains.get(e.index)?.[1] ?? e.to);
  for (const list of inSiblings.values()) sortByOtherCross(list, e => { const c = edgeChains.get(e.index); return c ? c[c.length - 2] : e.from; });

  const portShift = (list: number[] | undefined, edgeIdx: number): number => {
    if (!list || list.length <= 1) return 0;
    const pos = list.indexOf(edgeIdx);
    return (pos - (list.length - 1) / 2) * 14;
  };

  // Compute outer margin for back-edges (cycles).
  const maxRight = Math.max(...posNodes.map(n => n.x + n.width), ...posSubgraphs.map(s => s.x + s.width), 0);
  const maxBottom = Math.max(...posNodes.map(n => n.y + n.height), ...posSubgraphs.map(s => s.y + s.height), 0);
  let backEdgeLane = 0;

  const posEdges: PositionedEdge[] = [];
  const f = (n: number) => Math.round(n * 10) / 10;

  for (const e of iEdges) {
    if (e.selfLoop) {
      const n = posNodeMap.get(e.origFrom)!;
      const sx = n.x + n.width, sy = n.y + n.height * 0.3;
      const ex = n.x + n.width, ey = n.y + n.height * 0.72;
      const loopX = sx + 42;
      const path = `M ${f(sx)} ${f(sy)} C ${f(loopX)} ${f(sy - 16)}, ${f(loopX)} ${f(ey + 16)}, ${f(ex)} ${f(ey)}`;
      const mid = { x: loopX - 6, y: (sy + ey) / 2 };
      posEdges.push({
        from: e.origFrom, to: e.origTo, line: e.line, start: e.start, end: e.end, path,
        ...(e.labelMetrics && {
          labelLines: e.labelMetrics.lines,
          labelBox: { x: mid.x, y: mid.y - e.labelMetrics.height / 2, width: e.labelMetrics.width, height: e.labelMetrics.height },
        }),
      });
      continue;
    }

    if (e.reversed) {
      const src = posNodeMap.get(e.origFrom)!;
      const dst = posNodeMap.get(e.origTo)!;
      const laneOffset = 34 + backEdgeLane++ * 28;
      let path: string, mid: { x: number; y: number };
      if (!horizontal) {
        const sx = src.x + src.width, sy = src.y + src.height / 2;
        const ex = dst.x + dst.width, ey = dst.y + dst.height / 2;
        const gutterX = maxRight + laneOffset;
        path = `M ${f(sx)} ${f(sy)} C ${f(gutterX)} ${f(sy)}, ${f(gutterX)} ${f(ey)}, ${f(ex)} ${f(ey)}`;
        mid = { x: Math.max(sx, ex) * 0.25 + gutterX * 0.75, y: (sy + ey) / 2 };
      } else {
        const sx = src.x + src.width / 2, sy = src.y + src.height;
        const ex = dst.x + dst.width / 2, ey = dst.y + dst.height;
        const gutterY = maxBottom + laneOffset;
        path = `M ${f(sx)} ${f(sy)} C ${f(sx)} ${f(gutterY)}, ${f(ex)} ${f(gutterY)}, ${f(ex)} ${f(ey)}`;
        mid = { x: (sx + ex) / 2, y: Math.max(sy, ey) * 0.25 + gutterY * 0.75 };
      }
      posEdges.push({
        from: e.origFrom, to: e.origTo, line: e.line, start: e.start, end: e.end, path,
        ...(e.labelMetrics && {
          labelLines: e.labelMetrics.lines,
          labelBox: { x: mid.x - e.labelMetrics.width / 2, y: mid.y - e.labelMetrics.height / 2, width: e.labelMetrics.width, height: e.labelMetrics.height },
        }),
      });
      continue;
    }

    const chain = edgeChains.get(e.index) ?? [e.from, e.to];
    const srcNode = posNodeMap.get(e.from)!;
    const dstNode = posNodeMap.get(e.to)!;
    const second = items.get(chain[1])!;
    const penult = items.get(chain[chain.length - 2])!;
    const pStart = boundaryPoint(srcNode, second.cx, second.cy, portShift(outSiblings.get(e.from), e.index), horizontal);
    const pEnd = boundaryPoint(dstNode, penult.cx, penult.cy, portShift(inSiblings.get(e.to), e.index), horizontal);
    const waypoints: Array<{ x: number; y: number }> = [pStart];
    for (let k = 1; k < chain.length - 1; k++) {
      const v = items.get(chain[k])!;
      waypoints.push({ x: v.cx, y: v.cy });
    }
    waypoints.push(pEnd);
    const { path, mid } = buildSpline(waypoints, horizontal);
    posEdges.push({
      from: e.origFrom,
      to: e.origTo,
      line: e.line,
      start: e.start,
      end: e.end,
      path,
      ...(e.labelMetrics && {
        labelLines: e.labelMetrics.lines,
        labelBox: { x: mid.x - e.labelMetrics.width / 2, y: mid.y - e.labelMetrics.height / 2, width: e.labelMetrics.width, height: e.labelMetrics.height },
      }),
    });
  }

  // 8. Normalize coordinates so the entire bounding box (nodes, subgraphs, back-edges, labels) starts at CANVAS_PAD.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const include = (x0: number, y0: number, x1: number, y1: number) => {
    minX = Math.min(minX, x0); minY = Math.min(minY, y0);
    maxX = Math.max(maxX, x1); maxY = Math.max(maxY, y1);
  };
  for (const n of posNodes) include(n.x, n.y, n.x + n.width, n.y + n.height);
  for (const s of posSubgraphs) include(s.x, s.y, s.x + s.width, s.y + s.height);
  for (const e of posEdges) {
    if (e.labelBox) include(e.labelBox.x, e.labelBox.y, e.labelBox.x + e.labelBox.width, e.labelBox.y + e.labelBox.height);
    const nums = e.path.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
    for (let i = 0; i + 1 < nums.length; i += 2) include(nums[i], nums[i + 1], nums[i], nums[i + 1]);
  }
  if (!Number.isFinite(minX)) { minX = 0; minY = 0; maxX = 200; maxY = 100; }

  const shiftX = CANVAS_PAD - minX;
  const shiftY = CANVAS_PAD - minY;
  for (const n of posNodes) { n.x = f(n.x + shiftX); n.y = f(n.y + shiftY); }
  for (const s of posSubgraphs) { s.x = f(s.x + shiftX); s.y = f(s.y + shiftY); }
  for (const e of posEdges) {
    if (e.labelBox) { e.labelBox.x = f(e.labelBox.x + shiftX); e.labelBox.y = f(e.labelBox.y + shiftY); }
    e.path = shiftSvgPath(e.path, shiftX, shiftY);
  }

  return {
    width: Math.ceil(maxX - minX + CANVAS_PAD * 2),
    height: Math.ceil(maxY - minY + CANVAS_PAD * 2),
    nodes: posNodes,
    edges: posEdges,
    subgraphs: posSubgraphs,
  };
}

function shiftSvgPath(path: string, dx: number, dy: number): string {
  const f = (n: number) => Math.round(n * 10) / 10;
  let axis = 0;
  return path.replace(/([MLCQ])|(-?\d+(?:\.\d+)?)/g, (tok, cmd: string | undefined, num: string | undefined) => {
    if (cmd) { axis = 0; return cmd; }
    const val = Number(num) + (axis++ % 2 === 0 ? dx : dy);
    return String(f(val));
  });
}

export const FLOWCHART_FONT = {
  nodeSize: FONT_SIZE,
  nodeLineHeight: LINE_HEIGHT,
  labelSize: LABEL_FONT_SIZE,
  labelLineHeight: LABEL_LINE_HEIGHT,
} as const;
