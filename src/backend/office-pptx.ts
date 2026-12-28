import type {
  OfficeAlign, OfficePptxPreview, OfficeTextRun, PptxElement, PptxImageElement, PptxSlide,
  PptxTableElement, PptxTextElement, PptxTextParagraph, SlideBox,
} from '../shared/office';
import type { OfficeZipReader } from './office-preview';

const MAX_SLIDES = 80;
const DEFAULT_SLIDE_CX = 12_192_000; // 13.333 in (16:9 widescreen)
const DEFAULT_SLIDE_CY = 6_858_000;  // 7.5 in
const EMU_PER_PT = 12_700;

function parseHexColor(value?: string): string | undefined {
  if (!value) return undefined;
  const clean = value.trim().replace(/^#/, '');
  return /^[0-9a-fA-F]{6}$/.test(clean) ? `#${clean}` : undefined;
}

function parseAlign(value?: string): OfficeAlign | undefined {
  switch (value) {
    case 'ctr': return 'center';
    case 'r': return 'right';
    case 'just': return 'justify';
    case 'l': return 'left';
    default: return undefined;
  }
}

function toSlideBox(x: number, y: number, cx: number, cy: number, slideCx: number, slideCy: number): SlideBox | undefined {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(cx) || !Number.isFinite(cy) || cx <= 0 || cy <= 0) return undefined;
  return {
    left: Math.max(-5, Math.min(100, (x / slideCx) * 100)),
    top: Math.max(-5, Math.min(100, (y / slideCy) * 100)),
    width: Math.max(1, Math.min(105, (cx / slideCx) * 100)),
    height: Math.max(1, Math.min(105, (cy / slideCy) * 100)),
  };
}

function placeholderRole(phType?: string): 'title' | 'subtitle' | 'body' | 'footer' | undefined {
  if (!phType) return undefined;
  if (phType === 'title' || phType === 'ctrTitle') return 'title';
  if (phType === 'subTitle') return 'subtitle';
  if (phType === 'ftr' || phType === 'dt' || phType === 'sldNum') return 'footer';
  return 'body';
}

interface LayoutPlaceholders {
  byKey: Map<string, SlideBox>;
  byType: Map<string, SlideBox>;
}

/** Reads placeholder bounding boxes from a slideLayout XML so title/body placeholders inherit positions cleanly. */
async function readLayoutBoxes(reader: OfficeZipReader, layoutFile: string, slideCx: number, slideCy: number): Promise<LayoutPlaceholders> {
  const byKey = new Map<string, SlideBox>();
  const byType = new Map<string, SlideBox>();
  if (!reader.has(layoutFile)) return { byKey, byType };
  let inSp = false, phType = '', phIdx = '';
  let inXfrm = false, x = NaN, y = NaN, cx = NaN, cy = NaN;
  await reader.xml(layoutFile, {
    open(tag, a) {
      if (tag === 'sp') { inSp = true; phType = phIdx = ''; x = y = cx = cy = NaN; }
      else if (inSp && tag === 'ph') { phType = a.type ?? ''; phIdx = a.idx ?? ''; }
      else if (inSp && tag === 'xfrm') inXfrm = true;
      else if (inXfrm && tag === 'off') { x = Number(a.x); y = Number(a.y); }
      else if (inXfrm && tag === 'ext') { cx = Number(a.cx); cy = Number(a.cy); }
    },
    close(tag) {
      if (tag === 'xfrm') inXfrm = false;
      if (tag === 'sp') {
        const box = toSlideBox(x, y, cx, cy, slideCx, slideCy);
        if (box && (phType || phIdx)) {
          byKey.set(`${phType}:${phIdx}`, box);
          if (phType && !byType.has(phType)) byType.set(phType, box);
        }
        inSp = false;
      }
    },
  }).catch(() => {});
  return { byKey, byType };
}

/** Extracts slide aspect ratio, positioned text boxes, images, tables, backgrounds, and speaker notes from `.pptx`. */
export async function parsePptxPreview(reader: OfficeZipReader): Promise<OfficePptxPreview> {
  const main = 'ppt/presentation.xml';
  const rels = await reader.optionalRelationships(main);
  let slideCx = DEFAULT_SLIDE_CX;
  let slideCy = DEFAULT_SLIDE_CY;
  const slideFiles: string[] = [];

  await reader.xml(main, {
    open(tag, a) {
      if (tag === 'sldSz') {
        const cx = Number(a.cx), cy = Number(a.cy);
        if (Number.isFinite(cx) && cx > 0 && Number.isFinite(cy) && cy > 0) { slideCx = cx; slideCy = cy; }
      } else if (tag === 'sldId') {
        const target = rels.get(a['r:id'] ?? a.id ?? '');
        if (target) slideFiles.push(target);
      }
    },
  });

  const truncated = slideFiles.length > MAX_SLIDES;
  const layoutCache = new Map<string, LayoutPlaceholders>();
  const imageCache = new Map<string, string | undefined>();
  const slides: PptxSlide[] = [];

  for (const [idx, slideFile] of slideFiles.slice(0, MAX_SLIDES).entries()) {
    if (!reader.has(slideFile)) continue;
    const slideRels = await reader.optionalRelationships(slideFile);
    let layout: LayoutPlaceholders | undefined;
    let notesFile: string | undefined;
    for (const target of slideRels.values()) {
      if (!layout && target.includes('slideLayouts/')) {
        if (!layoutCache.has(target)) layoutCache.set(target, await readLayoutBoxes(reader, target, slideCx, slideCy));
        layout = layoutCache.get(target);
      } else if (!notesFile && target.includes('notesSlides/')) {
        notesFile = target;
      }
    }

    const elements: PptxElement[] = [];
    const pendingImages: { el: PptxImageElement; target: string }[] = [];
    let slideBg: string | undefined;

    // Parse slide XML elements: bg, sp (text shape), pic (image), graphicFrame (table).
    let inBg = false;
    let mode: '' | 'sp' | 'pic' | 'frame' = '';
    let spDepth = 0;
    let inSpPr = false, inLn = false, inXfrm = false, inTxBody = false;
    let x = NaN, y = NaN, cx = NaN, cy = NaN;
    let phType = '', phIdx = '';
    let shapeFill: string | undefined, shapeBorder: string | undefined;
    let paragraphs: PptxTextParagraph[] = [];
    let curPara: PptxTextParagraph | undefined;
    let inRun = false, inRPr = false, inText = false;
    let curRun: OfficeTextRun | undefined;
    let curRunText = '';
    let picAlt = '', picRid = '';

    // Table state inside graphicFrame
    let inTbl = false;
    let tblRows: PptxTableElement['rows'] = [];
    let curTblRow: PptxTableElement['rows'][number] | undefined;
    let curTblCell: PptxTableElement['rows'][number]['cells'][number] | undefined;
    let curTblCellText = '';

    const flushRun = () => {
      if (!curPara || !curRun) return;
      if (curRunText) {
        curPara.runs.push({ ...curRun, text: curRunText });
        curRunText = '';
      }
    };

    await reader.xml(slideFile, {
      open(tag, a) {
        if (tag === 'bg') { inBg = true; return; }
        if (inBg && tag === 'srgbClr' && !slideBg) { slideBg = parseHexColor(a.val); return; }

        if (!mode && tag === 'sp') {
          mode = 'sp'; spDepth = 1;
          x = y = cx = cy = NaN; phType = phIdx = '';
          shapeFill = shapeBorder = undefined;
          paragraphs = [];
          return;
        }
        if (mode === 'sp' && tag === 'sp') { spDepth++; return; }

        if (!mode && tag === 'pic') {
          mode = 'pic';
          x = y = cx = cy = NaN; picAlt = picRid = '';
          return;
        }
        if (!mode && tag === 'graphicFrame') {
          mode = 'frame';
          x = y = cx = cy = NaN;
          inTbl = false; tblRows = [];
          return;
        }

        if (!mode) return;

        if (tag === 'spPr') { inSpPr = true; return; }
        if (inSpPr && tag === 'ln') { inLn = true; return; }
        if (tag === 'xfrm') { inXfrm = true; return; }
        if (inXfrm && tag === 'off') { x = Number(a.x); y = Number(a.y); return; }
        if (inXfrm && tag === 'ext') { cx = Number(a.cx); cy = Number(a.cy); return; }

        if (mode === 'sp') {
          if (tag === 'ph') { phType = a.type ?? ''; phIdx = a.idx ?? ''; return; }
          if (inSpPr && !inTxBody && tag === 'srgbClr') {
            const c = parseHexColor(a.val);
            if (inLn) shapeBorder = c;
            else if (!shapeFill) shapeFill = c;
            return;
          }
          if (tag === 'txBody') { inTxBody = true; return; }
          if (!inTxBody) return;
          if (tag === 'p') { curPara = { runs: [] }; return; }
          if (curPara && tag === 'pPr') {
            const align = parseAlign(a.algn);
            if (align) curPara.align = align;
            const lvl = Number.parseInt(a.lvl ?? '', 10);
            if (Number.isInteger(lvl) && lvl > 0) curPara.level = Math.min(lvl, 5);
            return;
          }
          if (curPara && (tag === 'buChar' || tag === 'buAutoNum')) { curPara.bullet = true; return; }
          if (curPara && tag === 'buNone') { curPara.bullet = false; return; }
          if (curPara && tag === 'r') { inRun = true; curRun = { text: '' }; curRunText = ''; return; }
          if (inRun && tag === 'rPr' && curRun) {
            inRPr = true;
            if (a.b === '1' || a.b === 'true') curRun.bold = true;
            if (a.i === '1' || a.i === 'true') curRun.italic = true;
            if (a.u && a.u !== 'none') curRun.underline = true;
            if (a.strike && a.strike !== 'noStrike') curRun.strike = true;
            const sz = Number.parseInt(a.sz ?? '', 10);
            if (Number.isFinite(sz) && sz >= 600 && sz <= 9600) curRun.sizePt = sz / 100;
            return;
          }
          if (inRPr && curRun && tag === 'srgbClr') { const c = parseHexColor(a.val); if (c) curRun.color = c; return; }
          if (inRun && tag === 't') { inText = true; return; }
          if (curPara && tag === 'br') { flushRun(); curPara.runs.push({ text: '', break: true }); return; }
          return;
        }

        if (mode === 'pic') {
          if (tag === 'cNvPr') picAlt = a.descr || a.name || '';
          else if (tag === 'blip') picRid = a['r:embed'] ?? a['r:id'] ?? a.embed ?? '';
          return;
        }

        if (mode === 'frame') {
          if (tag === 'tbl') { inTbl = true; tblRows = []; return; }
          if (!inTbl) return;
          if (tag === 'tr') { curTblRow = { cells: [] }; tblRows.push(curTblRow); return; }
          if (curTblRow && tag === 'tc') {
            if (a.hMerge === '1' || a.vMerge === '1') { curTblCell = undefined; return; }
            const cs = Number.parseInt(a.gridSpan ?? '1', 10);
            const rs = Number.parseInt(a.rowSpan ?? '1', 10);
            curTblCell = {
              text: '',
              ...(Number.isInteger(cs) && cs > 1 ? { colSpan: cs } : {}),
              ...(Number.isInteger(rs) && rs > 1 ? { rowSpan: rs } : {}),
            };
            curTblCellText = '';
            curTblRow.cells.push(curTblCell);
            return;
          }
          if (curTblCell && tag === 'rPr' && (a.b === '1' || a.b === 'true')) curTblCell.bold = true;
          if (curTblCell && tag === 't') inText = true;
          if (curTblCell && tag === 'p' && curTblCellText) curTblCellText += '\n';
        }
      },
      text(value) {
        if (!inText) return;
        if (mode === 'sp') curRunText += value;
        else if (mode === 'frame' && curTblCell) curTblCellText += value;
      },
      close(tag) {
        if (tag === 'bg') { inBg = false; return; }
        if (tag === 't') { inText = false; return; }
        if (tag === 'rPr') { inRPr = false; return; }
        if (tag === 'xfrm') { inXfrm = false; return; }
        if (tag === 'ln') { inLn = false; return; }
        if (tag === 'spPr') { inSpPr = false; return; }

        if (mode === 'sp') {
          if (tag === 'r') { flushRun(); inRun = false; curRun = undefined; return; }
          if (tag === 'p') {
            if (curPara && curPara.runs.some(r => r.text.trim() || r.break)) paragraphs.push(curPara);
            curPara = undefined;
            return;
          }
          if (tag === 'txBody') { inTxBody = false; return; }
          if (tag === 'sp') {
            spDepth--;
            if (spDepth > 0) return;
            mode = '';
            const explicitBox = toSlideBox(x, y, cx, cy, slideCx, slideCy);
            const inheritedBox = layout?.byKey.get(`${phType}:${phIdx}`) ?? (phType ? layout?.byType.get(phType) : undefined);
            const box = explicitBox ?? inheritedBox;
            const role = placeholderRole(phType);
            if (paragraphs.length > 0) {
              const el: PptxTextElement = {
                type: 'text',
                ...(box ? { box } : {}),
                ...(role ? { role } : {}),
                ...(shapeFill ? { fill: shapeFill } : {}),
                ...(shapeBorder ? { border: shapeBorder } : {}),
                paragraphs,
              };
              elements.push(el);
            }
          }
          return;
        }

        if (mode === 'pic' && tag === 'pic') {
          mode = '';
          const target = picRid ? slideRels.get(picRid) : undefined;
          const box = toSlideBox(x, y, cx, cy, slideCx, slideCy);
          if (target) {
            const el: PptxImageElement = { type: 'image', ...(box ? { box } : {}), dataUrl: '', ...(picAlt ? { alt: picAlt } : {}) };
            pendingImages.push({ el, target });
            elements.push(el);
          }
          return;
        }

        if (mode === 'frame') {
          if (tag === 'tc' && curTblCell) {
            curTblCell.text = curTblCellText.trim();
            curTblCell = undefined;
            return;
          }
          if (tag === 'tr') { curTblRow = undefined; return; }
          if (tag === 'tbl') { inTbl = false; return; }
          if (tag === 'graphicFrame') {
            mode = '';
            const box = toSlideBox(x, y, cx, cy, slideCx, slideCy);
            if (tblRows.length > 0) {
              elements.push({ type: 'table', ...(box ? { box } : {}), rows: tblRows });
            }
          }
        }
      },
    });

    for (const item of pendingImages) {
      if (!imageCache.has(item.target)) {
        imageCache.set(item.target, await reader.readImageDataUrl(item.target));
      }
      item.el.dataUrl = imageCache.get(item.target) ?? '';
    }

    // Speaker notes (optional).
    let notes = '';
    if (notesFile && reader.has(notesFile)) {
      let readingNote = false;
      await reader.xml(notesFile, {
        open(tag) { if (tag === 't') readingNote = true; },
        text(v) { if (readingNote) notes += v; },
        close(tag) { if (tag === 't') readingNote = false; if (tag === 'p' && notes && !notes.endsWith('\n')) notes += '\n'; },
      }).catch(() => {});
      notes = notes.trim();
    }

    slides.push({
      index: idx + 1,
      ...(slideBg ? { background: slideBg } : {}),
      elements: elements.filter(el => el.type !== 'image' || el.dataUrl.length > 0),
      ...(notes ? { notes } : {}),
    });
  }

  return {
    kind: 'pptx',
    aspectRatio: slideCx / slideCy,
    widthPt: slideCx / EMU_PER_PT,
    slides,
    truncated,
  };
}
