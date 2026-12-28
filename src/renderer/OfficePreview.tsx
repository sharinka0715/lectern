import { Fragment, useCallback, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type {
  DocxBlock, DocxImage, DocxParagraph, OfficeDocxPreview, OfficePptxPreview, OfficePreviewData,
  OfficeSheet, OfficeTextRun, OfficeXlsxPreview, PptxSlide,
} from '../shared/office';
import { t } from '../shared/i18n';
import { copyWithToast } from './ContextMenu';
import { ImagePreviewDialog } from './ChatImage';
import type { ArtifactPreview } from '../shared/types';
import './office-preview.css';

function colName(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function dataUrlToPreview(name: string, dataUrl: string): ArtifactPreview {
  const m = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
  const mime = m?.[1] || 'image/png';
  const bin = m ? atob(m[2]) : '';
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { path: name, name, size: bytes.length, mime, kind: 'image', truncated: false, data: bytes };
}

function renderRuns(runs: OfficeTextRun[], scalePt?: number): ReactNode {
  return runs.map((run, idx) => {
    if (run.break) return <br key={idx} />;
    let node: ReactNode = run.text;
    if (run.code) node = <code className="office-inline-code">{node}</code>;
    if (run.bold) node = <strong>{node}</strong>;
    if (run.italic) node = <em>{node}</em>;
    if (run.underline) node = <u>{node}</u>;
    if (run.strike) node = <s>{node}</s>;
    if (run.sup) node = <sup>{node}</sup>;
    if (run.sub) node = <sub>{node}</sub>;
    const style: CSSProperties | undefined = (run.color || (run.sizePt && scalePt))
      ? {
          ...(run.color ? { color: run.color } : {}),
          ...(run.sizePt && scalePt ? { fontSize: `clamp(10px, ${((run.sizePt / scalePt) * 100).toFixed(2)}cqw, 48px)` } : {}),
        }
      : undefined;
    if (run.href && /^https?:\/\//i.test(run.href)) {
      node = <a href={run.href} target="_blank" rel="noreferrer noopener" style={style}>{node}</a>;
    } else if (style) {
      node = <span style={style}>{node}</span>;
    }
    return <Fragment key={idx}>{node}</Fragment>;
  });
}

function renderDocxParagraph(para: DocxParagraph, key: string | number): ReactNode {
  const style: CSSProperties | undefined = para.align ? { textAlign: para.align } : undefined;
  const content = renderRuns(para.runs);
  if (para.heading === 1) return <h1 key={key} style={style}>{content}</h1>;
  if (para.heading === 2) return <h2 key={key} style={style}>{content}</h2>;
  if (para.heading === 3) return <h3 key={key} style={style}>{content}</h3>;
  if (para.heading === 4) return <h4 key={key} style={style}>{content}</h4>;
  if (para.heading === 5) return <h5 key={key} style={style}>{content}</h5>;
  if (para.heading === 6) return <h6 key={key} style={style}>{content}</h6>;
  return <p key={key} style={style}>{content}</p>;
}

function DocxPreview({ data, onZoomImage }: { data: OfficeDocxPreview; onZoomImage: (img: { name: string; dataUrl: string }) => void }) {
  if (data.blocks.length === 0) return <p className="artifact-note">{t('files.officeEmptyDoc')}</p>;

  // Group consecutive list paragraphs into <ul> / <ol> for semantic, clean indentation.
  const nodes: ReactNode[] = [];
  for (let i = 0; i < data.blocks.length; i++) {
    const block: DocxBlock = data.blocks[i];
    if (block.type === 'paragraph' && block.list) {
      const listKind = block.list;
      const items: DocxParagraph[] = [block];
      while (i + 1 < data.blocks.length) {
        const next = data.blocks[i + 1];
        if (next.type === 'paragraph' && next.list === listKind) { items.push(next); i++; }
        else break;
      }
      const Tag = listKind === 'ordered' ? 'ol' : 'ul';
      nodes.push(
        <Tag key={`list-${i}`} className="office-list">
          {items.map((item, j) => (
            <li key={j} style={item.level ? { marginInlineStart: `${item.level * 1.2}em` } : undefined}>
              {renderRuns(item.runs)}
            </li>
          ))}
        </Tag>,
      );
      continue;
    }
    if (block.type === 'paragraph') {
      nodes.push(renderDocxParagraph(block, i));
    } else if (block.type === 'pageBreak') {
      nodes.push(<hr key={i} className="office-page-break" />);
    } else if (block.type === 'image') {
      const img: DocxImage = block;
      nodes.push(
        <figure key={i} className="office-figure">
          <button
            type="button"
            className="office-img-btn"
            title={t('files.zoom')}
            onClick={() => onZoomImage({ name: img.alt || t('files.image'), dataUrl: img.dataUrl })}
          >
            <img src={img.dataUrl} alt={img.alt || ''} draggable={false} />
          </button>
        </figure>,
      );
    } else if (block.type === 'table') {
      nodes.push(
        <div key={i} className="office-table-wrap">
          <table className="office-doc-table">
            <tbody>
              {block.rows.map((row, ri) => (
                <tr key={ri} data-header={row.header || undefined}>
                  {row.cells.map((cell, ci) => {
                    const CellTag = row.header ? 'th' : 'td';
                    return (
                      <CellTag key={ci} colSpan={cell.colSpan} rowSpan={cell.rowSpan} data-shaded={cell.shaded || undefined}>
                        {cell.blocks.map((cb, bi) => cb.type === 'paragraph'
                          ? renderDocxParagraph(cb, bi)
                          : (
                            <button
                              key={bi}
                              type="button"
                              className="office-img-btn"
                              title={t('files.zoom')}
                              onClick={() => onZoomImage({ name: cb.alt || t('files.image'), dataUrl: cb.dataUrl })}
                            >
                              <img src={cb.dataUrl} alt={cb.alt || ''} draggable={false} />
                            </button>
                          ))}
                      </CellTag>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
    }
  }

  return (
    <div className="office-doc-scroll">
      <article className="office-doc-page">{nodes}</article>
    </div>
  );
}

export function SheetPreview({ sheets }: { sheets: OfficeSheet[] }) {
  const [active, setActive] = useState(0);
  const sheet = sheets[Math.min(active, Math.max(0, sheets.length - 1))];
  const colIndices = useMemo(
    () => Array.from({ length: sheet?.colCount ?? 0 }, (_, i) => i),
    [sheet?.colCount],
  );

  if (!sheet || sheet.rowCount === 0 || sheet.colCount === 0) {
    return (
      <div className="office-sheet-shell">
        <div className="office-sheet-scroll"><p className="artifact-note">{t('files.officeEmptySheet')}</p></div>
        {sheets.length > 1 && (
          <div className="office-sheet-tabs" role="tablist">
            {sheets.map((s, idx) => (
              <button key={idx} type="button" role="tab" aria-selected={idx === active} className="office-sheet-tab" onClick={() => setActive(idx)}>{s.name}</button>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="office-sheet-shell">
      {(sheet.truncatedRows || sheet.truncatedCols) && (
        <div className="office-sheet-banner">
          {sheet.truncatedRows && <span>{t('files.officeSheetRowsTruncated', { rows: sheet.rowCount })}</span>}
          {sheet.truncatedCols && <span>{t('files.officeSheetColsTruncated', { cols: sheet.colCount })}</span>}
        </div>
      )}
      <div className="office-sheet-scroll">
        <table className="office-sheet-table">
          <thead>
            <tr>
              <th className="office-sheet-corner" aria-hidden="true" />
              {colIndices.map(c => (
                <th
                  key={c}
                  className="office-sheet-colhead"
                  style={sheet.colWidths?.[c] ? { minWidth: `${sheet.colWidths[c]}px` } : undefined}
                >
                  {colName(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sheet.rows.map(row => {
              const byCol = new Map(row.cells.map(cell => [cell.col, cell]));
              return (
                <tr key={row.row} data-first={row.row === 0 || undefined}>
                  <th className="office-sheet-rowhead">{row.row + 1}</th>
                  {colIndices.map(c => {
                    const cell = byCol.get(c);
                    if (cell?.covered) return null;
                    const value = cell?.value ?? '';
                    const align = cell?.align ?? (cell?.numeric ? 'right' : undefined);
                    return (
                      <td
                        key={c}
                        colSpan={cell?.colSpan}
                        rowSpan={cell?.rowSpan}
                        data-num={cell?.numeric || undefined}
                        data-bold={cell?.bold || undefined}
                        style={align ? { textAlign: align } : undefined}
                        title={cell?.formula ? `${value} (${cell.formula})` : value || undefined}
                        onClick={() => { if (value) copyWithToast(value, t('files.officeCellCopied')); }}
                      >
                        {value}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {sheets.length > 1 && (
        <div className="office-sheet-tabs" role="tablist">
          {sheets.map((s, idx) => (
            <button
              key={idx}
              type="button"
              role="tab"
              aria-selected={idx === active}
              className="office-sheet-tab"
              onClick={() => setActive(idx)}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function SlideCanvas({
  slide,
  aspectRatio,
  widthPt,
  onZoomImage,
}: {
  slide: PptxSlide;
  aspectRatio: number;
  widthPt: number;
  onZoomImage: (img: { name: string; dataUrl: string }) => void;
}) {
  const positioned = slide.elements.filter(el => !!el.box);
  const unpositioned = slide.elements.filter(el => !el.box);
  const canvasStyle: CSSProperties = {
    aspectRatio: `${aspectRatio}`,
    ...(slide.background ? { background: slide.background } : {}),
  };

  return (
    <div className="office-slide-canvas" style={canvasStyle}>
      {positioned.map((el, idx) => {
        const box = el.box!;
        const boxStyle: CSSProperties = {
          left: `${box.left}%`,
          top: `${box.top}%`,
          width: `${box.width}%`,
          height: `${box.height}%`,
        };
        if (el.type === 'image') {
          return (
            <button
              key={`p-${idx}`}
              type="button"
              className="office-slide-el office-slide-pic"
              style={boxStyle}
              title={t('files.zoom')}
              onClick={() => onZoomImage({ name: el.alt || t('files.image'), dataUrl: el.dataUrl })}
            >
              <img src={el.dataUrl} alt={el.alt || ''} draggable={false} />
            </button>
          );
        }
        if (el.type === 'table') {
          return (
            <div key={`p-${idx}`} className="office-slide-el office-slide-tbl-wrap" style={boxStyle}>
              <table className="office-slide-table">
                <tbody>
                  {el.rows.map((r, ri) => (
                    <tr key={ri}>
                      {r.cells.map((c, ci) => (
                        <td key={ci} colSpan={c.colSpan} rowSpan={c.rowSpan} data-bold={c.bold || undefined}>
                          {c.text}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return (
          <div
            key={`p-${idx}`}
            className="office-slide-el office-slide-text"
            data-role={el.role}
            style={{
              ...boxStyle,
              ...(el.fill ? { background: el.fill } : {}),
              ...(el.border ? { borderColor: el.border, borderWidth: '1px', borderStyle: 'solid' } : {}),
            }}
          >
            {el.paragraphs.map((p, pi) => (
              <p
                key={pi}
                className="office-slide-p"
                data-bullet={p.bullet || undefined}
                style={{
                  ...(p.align ? { textAlign: p.align } : {}),
                  ...(p.level ? { paddingInlineStart: `${p.level * 1.1}em` } : {}),
                }}
              >
                {p.bullet && <span className="office-slide-bullet" aria-hidden="true">•</span>}
                <span>{renderRuns(p.runs, widthPt)}</span>
              </p>
            ))}
          </div>
        );
      })}
      {unpositioned.length > 0 && (
        <div className="office-slide-flow">
          {unpositioned.map((el, idx) => el.type === 'text' ? (
            <div key={`f-${idx}`} className="office-slide-flow-text" data-role={el.role}>
              {el.paragraphs.map((p, pi) => (
                <p key={pi} className="office-slide-p" data-bullet={p.bullet || undefined}>
                  {p.bullet && <span className="office-slide-bullet" aria-hidden="true">•</span>}
                  <span>{renderRuns(p.runs, widthPt)}</span>
                </p>
              ))}
            </div>
          ) : el.type === 'image' ? (
            <button
              key={`f-${idx}`}
              type="button"
              className="office-img-btn"
              title={t('files.zoom')}
              onClick={() => onZoomImage({ name: el.alt || t('files.image'), dataUrl: el.dataUrl })}
            >
              <img src={el.dataUrl} alt={el.alt || ''} draggable={false} />
            </button>
          ) : null)}
        </div>
      )}
    </div>
  );
}

function PptxPreview({ data, onZoomImage }: { data: OfficePptxPreview; onZoomImage: (img: { name: string; dataUrl: string }) => void }) {
  const [current, setCurrent] = useState(0);
  const slideRefs = useRef<(HTMLElement | null)[]>([]);
  const total = data.slides.length;

  const jumpTo = (index: number) => {
    const next = Math.max(0, Math.min(total - 1, index));
    setCurrent(next);
    slideRefs.current[next]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  if (total === 0) return <p className="artifact-note">{t('files.officeEmptyDoc')}</p>;

  return (
    <div className="office-deck-shell">
      <div className="office-deck-bar">
        <span className="office-deck-count">{t('files.officeSlideCount', { current: current + 1, total })}</span>
        <div className="office-deck-nav">
          <button type="button" className="office-deck-btn" disabled={current <= 0} aria-label={t('files.officePrevSlide')} title={t('files.officePrevSlide')} onClick={() => jumpTo(current - 1)}>
            <ChevronLeft size={14} aria-hidden="true" />
          </button>
          <button type="button" className="office-deck-btn" disabled={current >= total - 1} aria-label={t('files.officeNextSlide')} title={t('files.officeNextSlide')} onClick={() => jumpTo(current + 1)}>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="office-deck-scroll">
        {data.slides.map((slide, idx) => (
          <section
            key={slide.index}
            ref={el => { slideRefs.current[idx] = el; }}
            className="office-slide-card"
            onClick={() => setCurrent(idx)}
          >
            <div className="office-slide-badge">{slide.index}</div>
            <SlideCanvas slide={slide} aspectRatio={data.aspectRatio} widthPt={data.widthPt} onZoomImage={onZoomImage} />
            {slide.notes && (
              <details className="office-slide-notes">
                <summary>{t('files.officeSpeakerNotes')}</summary>
                <p>{slide.notes}</p>
              </details>
            )}
          </section>
        ))}
      </div>
    </div>
  );
}

export function OfficePreview({ data }: { data: OfficePreviewData }) {
  const [zoomed, setZoomed] = useState<{ name: string; dataUrl: string } | null>(null);
  const readZoomed = useCallback(
    () => Promise.resolve(dataUrlToPreview(zoomed!.name, zoomed!.dataUrl)),
    [zoomed],
  );

  return (
    <>
      {data.kind === 'docx' ? <DocxPreview data={data} onZoomImage={setZoomed} />
        : data.kind === 'xlsx' ? <SheetPreview sheets={data.sheets} />
          : <PptxPreview data={data} onZoomImage={setZoomed} />}
      {zoomed && (
        <ImagePreviewDialog
          name={zoomed.name}
          readOriginal={readZoomed}
          onClose={() => setZoomed(null)}
        />
      )}
    </>
  );
}
