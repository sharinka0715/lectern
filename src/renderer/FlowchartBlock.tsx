import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, Code2, Copy, Maximize2, Minimize2, Minus, Plus, Workflow, X } from 'lucide-react';
import { contrastInkForFill, type ParsedFlowchart } from './flowchart-parse';
import { FLOWCHART_FONT, layoutFlowchart, type FlowchartLayout, type PositionedEdge, type PositionedNode } from './flowchart-layout';
import { clampPan, computeFitScale, scaleBounds, stepZoomScale, wheelDeltaPx, wheelZoomFactor, zoomAtPoint, type Point, type Size } from './image-viewer-math';
import { reportActionError } from './diagnostics';
import { t } from '../shared/i18n';

function renderNodeShape(node: PositionedNode) {
  const { x, y, width: w, height: h, shape, style } = node;
  const fill = style.fill ?? 'var(--flowchart-node-bg)';
  const stroke = style.stroke ?? 'var(--flowchart-node-border)';
  const strokeWidth = style.strokeWidth ?? 1.5;
  const strokeDasharray = style.strokeDasharray;
  const common = { fill, stroke, strokeWidth, strokeDasharray };

  switch (shape) {
    case 'rounded':
      return <rect x={x} y={y} width={w} height={h} rx={13} ry={13} {...common} />;
    case 'stadium':
      return <rect x={x} y={y} width={w} height={h} rx={h / 2} ry={h / 2} {...common} />;
    case 'subroutine':
      return <>
        <rect x={x} y={y} width={w} height={h} rx={5} ry={5} {...common} />
        <line x1={x + 9} y1={y} x2={x + 9} y2={y + h} stroke={stroke} strokeWidth={strokeWidth} />
        <line x1={x + w - 9} y1={y} x2={x + w - 9} y2={y + h} stroke={stroke} strokeWidth={strokeWidth} />
      </>;
    case 'cylinder': {
      const ry = Math.min(9, h * 0.16);
      const body = `M ${x} ${y + ry} L ${x} ${y + h - ry} A ${w / 2} ${ry} 0 0 0 ${x + w} ${y + h - ry} L ${x + w} ${y + ry} Z`;
      return <>
        <path d={body} {...common} />
        <ellipse cx={x + w / 2} cy={y + ry} rx={w / 2} ry={ry} {...common} />
      </>;
    }
    case 'circle':
      return <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} {...common} />;
    case 'doubleCircle':
      return <>
        <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} {...common} />
        <ellipse cx={x + w / 2} cy={y + h / 2} rx={Math.max(4, w / 2 - 4.5)} ry={Math.max(4, h / 2 - 4.5)} fill="none" stroke={stroke} strokeWidth={strokeWidth} />
      </>;
    case 'diamond': {
      const pts = `${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}`;
      return <polygon points={pts} strokeLinejoin="round" {...common} />;
    }
    case 'hexagon': {
      const b = Math.min(16, w * 0.18);
      const pts = `${x + b},${y} ${x + w - b},${y} ${x + w},${y + h / 2} ${x + w - b},${y + h} ${x + b},${y + h} ${x},${y + h / 2}`;
      return <polygon points={pts} strokeLinejoin="round" {...common} />;
    }
    case 'parallelogram': {
      const s = Math.min(14, w * 0.16);
      const pts = `${x + s},${y} ${x + w},${y} ${x + w - s},${y + h} ${x},${y + h}`;
      return <polygon points={pts} strokeLinejoin="round" {...common} />;
    }
    case 'parallelogramAlt': {
      const s = Math.min(14, w * 0.16);
      const pts = `${x},${y} ${x + w - s},${y} ${x + w},${y + h} ${x + s},${y + h}`;
      return <polygon points={pts} strokeLinejoin="round" {...common} />;
    }
    case 'trapezoid': {
      const s = Math.min(14, w * 0.16);
      const pts = `${x + s},${y} ${x + w - s},${y} ${x + w},${y + h} ${x},${y + h}`;
      return <polygon points={pts} strokeLinejoin="round" {...common} />;
    }
    case 'trapezoidAlt': {
      const s = Math.min(14, w * 0.16);
      const pts = `${x},${y} ${x + w},${y} ${x + w - s},${y + h} ${x + s},${y + h}`;
      return <polygon points={pts} strokeLinejoin="round" {...common} />;
    }
    case 'asymmetric': {
      const notch = Math.min(14, w * 0.16);
      const pts = `${x},${y} ${x + w},${y} ${x + w},${y + h} ${x},${y + h} ${x + notch},${y + h / 2}`;
      return <polygon points={pts} strokeLinejoin="round" {...common} />;
    }
    default:
      return <rect x={x} y={y} width={w} height={h} rx={7} ry={7} {...common} />;
  }
}

function markerUrl(prefix: string, kind: PositionedEdge['end']): string | undefined {
  if (kind === 'arrow') return `url(#${prefix}-arrow)`;
  if (kind === 'circle') return `url(#${prefix}-circle)`;
  if (kind === 'cross') return `url(#${prefix}-cross)`;
  return undefined;
}

export function FlowchartSvg({ layout, className }: { layout: FlowchartLayout; className?: string }) {
  const rawId = useId();
  const prefix = `fc-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg
      className={className ? `flowchart-svg ${className}` : 'flowchart-svg'}
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      width={layout.width}
      height={layout.height}
      role="img"
      aria-label={t('files.flowchartDiagram')}
    >
      <defs>
        <marker id={`${prefix}-arrow`} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M 1 1.5 L 9 5 L 1 8.5 L 2.8 5 Z" fill="var(--flowchart-edge)" />
        </marker>
        <marker id={`${prefix}-circle`} viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
          <circle cx="5" cy="5" r="3.4" fill="var(--flowchart-node-bg)" stroke="var(--flowchart-edge)" strokeWidth="1.6" />
        </marker>
        <marker id={`${prefix}-cross`} viewBox="0 0 10 10" refX="5" refY="5" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M 2 2 L 8 8 M 8 2 L 2 8" stroke="var(--flowchart-edge)" strokeWidth="1.8" strokeLinecap="round" />
        </marker>
      </defs>

      {layout.subgraphs.map(sub => (
        <g key={`sub-${sub.id}`} className="flowchart-subgraph">
          <rect
            x={sub.x}
            y={sub.y}
            width={sub.width}
            height={sub.height}
            rx={10}
            ry={10}
            fill={sub.style.fill ?? 'var(--flowchart-subgraph-bg)'}
            stroke={sub.style.stroke ?? 'var(--flowchart-subgraph-border)'}
            strokeWidth={sub.style.strokeWidth ?? 1.25}
            strokeDasharray={sub.style.strokeDasharray ?? '5 4'}
          />
          {sub.title && (
            <text
              x={sub.x + 12}
              y={sub.y + 21}
              className="flowchart-subgraph-title"
              fill={sub.style.color ?? contrastInkForFill(sub.style.fill) ?? 'var(--secondary-text)'}
            >
              {sub.title}
            </text>
          )}
        </g>
      ))}

      {layout.edges.map((edge, idx) => (
        <g key={`edge-${idx}`} className="flowchart-edge">
          {edge.line !== 'invisible' && (
            <path
              d={edge.path}
              fill="none"
              stroke="var(--flowchart-edge)"
              strokeWidth={edge.line === 'thick' ? 2.5 : 1.5}
              strokeDasharray={edge.line === 'dotted' ? '5 4' : undefined}
              strokeLinecap="round"
              strokeLinejoin="round"
              markerStart={markerUrl(prefix, edge.start)}
              markerEnd={markerUrl(prefix, edge.end)}
            />
          )}
          {edge.labelLines && edge.labelBox && (
            <g className="flowchart-edge-label">
              <rect
                x={edge.labelBox.x}
                y={edge.labelBox.y}
                width={edge.labelBox.width}
                height={edge.labelBox.height}
                rx={6}
                ry={6}
                fill="var(--flowchart-label-bg)"
                stroke="var(--flowchart-label-border)"
                strokeWidth={1}
              />
              <text
                x={edge.labelBox.x + edge.labelBox.width / 2}
                y={edge.labelBox.y + edge.labelBox.height / 2 - ((edge.labelLines.length - 1) * FLOWCHART_FONT.labelLineHeight) / 2}
                textAnchor="middle"
                dominantBaseline="central"
                fontSize={FLOWCHART_FONT.labelSize}
                fill="var(--flowchart-label-text)"
              >
                {edge.labelLines.map((line, lineIdx) => (
                  <tspan key={lineIdx} x={edge.labelBox!.x + edge.labelBox!.width / 2} dy={lineIdx === 0 ? 0 : FLOWCHART_FONT.labelLineHeight}>
                    {line}
                  </tspan>
                ))}
              </text>
            </g>
          )}
        </g>
      ))}

      {layout.nodes.map(node => {
        const textFill = node.style.color ?? contrastInkForFill(node.style.fill) ?? 'var(--flowchart-node-text)';
        const textCenterY = node.y + node.height / 2 + (node.shape === 'cylinder' ? 4 : 0);
        const startY = textCenterY - ((node.labelLines.length - 1) * FLOWCHART_FONT.nodeLineHeight) / 2;
        return (
          <g key={`node-${node.id}`} className="flowchart-node" data-node-id={node.id}>
            {renderNodeShape(node)}
            <text
              x={node.x + node.width / 2}
              y={startY}
              textAnchor="middle"
              dominantBaseline="central"
              fontSize={FLOWCHART_FONT.nodeSize}
              fill={textFill}
            >
              {node.labelLines.map((line, lineIdx) => (
                <tspan key={lineIdx} x={node.x + node.width / 2} dy={lineIdx === 0 ? 0 : FLOWCHART_FONT.nodeLineHeight}>
                  {line}
                </tspan>
              ))}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

type ZoomMode = 'fit' | 'actual' | 'custom';

function FlowchartZoomDialog({ layout, source, onCopy, copied, onClose }: {
  layout: FlowchartLayout; source: string; onCopy: () => void; copied: boolean; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<Size>({ width: 0, height: 0 });
  const [mode, setMode] = useState<ZoomMode>('fit');
  const [customScale, setCustomScale] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointerId: number; startX: number; startY: number; originPan: Point; moved: boolean } | null>(null);

  const natural = useMemo<Size>(() => ({ width: Math.max(1, layout.width), height: Math.max(1, layout.height) }), [layout.width, layout.height]);
  useLayoutEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); }, []);
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const measure = () => setViewport({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const fitScale = viewport.width > 0 && viewport.height > 0 ? computeFitScale(natural, viewport) : 1;
  const scale = mode === 'fit' ? fitScale : mode === 'actual' ? 1 : customScale;
  const actualSize = mode === 'actual';
  const bounds = scaleBounds(fitScale);
  const stateRef = useRef({ natural, viewport, fitScale, scale, pan, mode });
  stateRef.current = { natural, viewport, fitScale, scale, pan, mode };

  const resetToFit = useCallback(() => { setMode('fit'); setPan({ x: 0, y: 0 }); }, []);
  const setActual = useCallback(() => {
    const s = stateRef.current;
    setMode('actual');
    setPan(clampPan(s.pan, s.natural, s.viewport, 1));
  }, []);
  const stepZoom = useCallback((direction: 1 | -1) => {
    const s = stateRef.current;
    const next = zoomAtPoint({ scale: s.scale, pan: s.pan }, stepZoomScale(s.scale, direction, s.fitScale), { x: 0, y: 0 }, s.natural, s.viewport, s.fitScale);
    setMode('custom'); setCustomScale(next.scale); setPan(next.pan);
  }, []);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const s = stateRef.current;
      const box = el.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey) {
        const anchor = { x: event.clientX - (box.left + box.width / 2), y: event.clientY - (box.top + box.height / 2) };
        const dy = wheelDeltaPx(event.deltaY, event.deltaMode, box.height);
        const next = zoomAtPoint({ scale: s.scale, pan: s.pan }, s.scale * wheelZoomFactor(dy), anchor, s.natural, s.viewport, s.fitScale);
        setMode('custom'); setCustomScale(next.scale); setPan(next.pan);
      } else {
        const dx = wheelDeltaPx(event.deltaX, event.deltaMode, box.width);
        const dy = wheelDeltaPx(event.deltaY, event.deltaMode, box.height);
        setPan(clampPan({ x: s.pan.x - dx, y: s.pan.y - dy }, s.natural, s.viewport, s.scale));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag.current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, originPan: pan, moved: false };
    setDragging(true);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const cur = drag.current;
    if (!cur || cur.pointerId !== event.pointerId) return;
    const dx = event.clientX - cur.startX, dy = event.clientY - cur.startY;
    if (!cur.moved && Math.hypot(dx, dy) > 2) cur.moved = true;
    setPan(clampPan({ x: cur.originPan.x + dx, y: cur.originPan.y + dy }, natural, viewport, scale));
  };
  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    drag.current = null; setDragging(false);
  };
  const onDoubleClick = (event: MouseEvent<HTMLDivElement>) => {
    const el = canvas.current;
    if (!el) return;
    if (mode !== 'fit' && Math.abs(scale - fitScale) > 1e-3) { resetToFit(); return; }
    const box = el.getBoundingClientRect();
    const anchor = { x: event.clientX - (box.left + box.width / 2), y: event.clientY - (box.top + box.height / 2) };
    const targetScale = fitScale < 0.95 ? 1 : Math.min(bounds.max, fitScale * 1.8);
    const next = zoomAtPoint({ scale, pan }, targetScale, anchor, natural, viewport, fitScale);
    setMode(Math.abs(next.scale - 1) < 1e-3 ? 'actual' : 'custom'); setCustomScale(next.scale); setPan(next.pan);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === '+' || event.key === '=') { event.preventDefault(); stepZoom(1); }
    else if (event.key === '-' || event.key === '_') { event.preventDefault(); stepZoom(-1); }
    else if (event.key === '0') { event.preventDefault(); resetToFit(); }
    else if (event.key === '1') { event.preventDefault(); setActual(); }
  };

  return createPortal(
    <dialog className="chat-image-dialog flowchart-zoom-dialog" ref={dialog} aria-label={t('files.flowchartPreview')} closedby="any" tabIndex={-1}
      onKeyDown={onKeyDown}
      onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}
      onClose={onClose}
      data-source-length={source.length}>
      <div className="chat-image-dialog-bar">
        <span className="chat-image-dialog-name">{t('files.flowchartDiagram')}</span>
        <small className="chat-image-dialog-hint">{t('files.imageViewerHint')}</small>
        <button type="button" className="icon-button" title={t(copied ? 'files.copied' : 'files.copyCode')} onClick={onCopy}>
          {copied ? <Check size={17} /> : <Copy size={17} />}
        </button>
        <button type="button" className="icon-button" aria-label={t('files.closePreview')} onClick={() => dialog.current?.close()}><X size={19} /></button>
      </div>
      <div className="chat-image-canvas" ref={canvas} data-actual-size={actualSize} data-zoom={Math.round(scale * 100)}
        data-pan={`${Math.round(pan.x)},${Math.round(pan.y)}`}>
        <div className="chat-image-stage" data-ready="true" data-dragging={dragging ? 'true' : undefined}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}
          onDoubleClick={onDoubleClick}>
          <div className="flowchart-zoom-surface"
            style={{ width: `${natural.width}px`, height: `${natural.height}px`, transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${scale})` }}>
            <FlowchartSvg layout={layout} />
          </div>
        </div>
        <div className="chat-image-hud" role="toolbar" aria-label={t('files.flowchartActions')}
          onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
          <button type="button" className="icon-button" aria-label={t('files.zoomOut')} title={t('files.zoomOut')}
            disabled={scale <= bounds.min + 1e-4} onClick={() => stepZoom(-1)}><Minus size={15} /></button>
          <button type="button" className="chat-image-zoom-readout" aria-label={t('files.resetZoom')} title={t('files.resetZoom')}
            onClick={resetToFit}>{Math.round(scale * 100)}%</button>
          <button type="button" className="icon-button" aria-label={t('files.zoomIn')} title={t('files.zoomIn')}
            disabled={scale >= bounds.max - 1e-4} onClick={() => stepZoom(1)}><Plus size={15} /></button>
          <span className="chat-image-hud-sep" aria-hidden="true" />
          <button type="button" className="chat-image-size-toggle" aria-label={t(actualSize ? 'files.fitWindow' : 'files.actualSize')}
            title={t(actualSize ? 'files.fitWindow' : 'files.actualSize')}
            onClick={actualSize ? resetToFit : setActual}>
            {actualSize ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
            <span>{actualSize ? t('files.fitWindow') : '1:1'}</span>
          </button>
        </div>
      </div>
    </dialog>,
    document.body,
  );
}

export function FlowchartBlock({ parsed, source, children }: { parsed: ParsedFlowchart; source: string; children?: ReactNode }) {
  const layout = useMemo(() => layoutFlowchart(parsed), [parsed]);
  const [showSource, setShowSource] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(id);
  }, [copied]);

  const copy = useCallback(() => {
    void window.desktop.copyText(source.replace(/\n$/, '')).then(() => setCopied(true)).catch(error => reportActionError(error, '复制代码失败'));
  }, [source]);

  return (
    <div className="code-block flowchart-block" data-code-source={source} data-flowchart-view={showSource ? 'source' : 'diagram'}>
      {showSource ? <pre>{children}</pre> : (
        <div className="flowchart-viewport" onDoubleClick={() => setZoomed(true)}>
          <FlowchartSvg layout={layout} />
        </div>
      )}
      <div className="flowchart-actions" role="toolbar" aria-label={t('files.flowchartActions')}>
        <button type="button" className="flowchart-btn" aria-label={t(showSource ? 'files.showRendered' : 'files.showSource')}
          title={t(showSource ? 'files.showRendered' : 'files.showSource')} onClick={() => setShowSource(v => !v)}>
          {showSource ? <Workflow size={14} /> : <Code2 size={14} />}
        </button>
        {!showSource && (
          <button type="button" className="flowchart-btn" aria-label={t('files.zoom')} title={t('files.zoom')} onClick={() => setZoomed(true)}>
            <Maximize2 size={14} />
          </button>
        )}
        <button type="button" className="flowchart-btn" aria-label={t(copied ? 'files.copiedCode' : 'files.copyCode')}
          title={t(copied ? 'files.copied' : 'files.copyCode')} data-copied={copied || undefined} onClick={copy}>
          {copied ? <Check size={14} /> : <Copy size={14} />}
        </button>
      </div>
      {zoomed && <FlowchartZoomDialog layout={layout} source={source} onCopy={copy} copied={copied} onClose={() => setZoomed(false)} />}
    </div>
  );
}
