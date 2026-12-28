import type {
  DocxBlock, DocxImage, DocxParagraph, DocxTable, DocxTableCell, OfficeAlign, OfficeDocxPreview, OfficeTextRun,
} from '../shared/office';
import type { OfficeZipReader } from './office-preview';

const MAX_BLOCKS = 4000;
const MAX_TABLE_ROWS = 400;
const MAX_RUNS_PER_PARA = 500;
const EMU_PER_PX = 9525;

function parseHexColor(value?: string): string | undefined {
  if (!value) return undefined;
  const clean = value.trim().replace(/^#/, '');
  return /^[0-9a-fA-F]{6}$/.test(clean) && clean.toLowerCase() !== 'auto' ? `#${clean}` : undefined;
}

function parseAlign(value?: string): OfficeAlign | undefined {
  switch (value) {
    case 'center': return 'center';
    case 'right': case 'end': return 'right';
    case 'both': case 'distribute': return 'justify';
    case 'left': case 'start': return 'left';
    default: return undefined;
  }
}

function headingFromStyle(styleId: string | undefined, styleMap: Map<string, { heading?: 1 | 2 | 3 | 4 | 5 | 6 }>): 1 | 2 | 3 | 4 | 5 | 6 | undefined {
  if (!styleId) return undefined;
  const mapped = styleMap.get(styleId)?.heading;
  if (mapped) return mapped;
  const m = /^(?:heading|\u6807\u9898|h)\s*([1-6])$/i.exec(styleId.trim());
  if (m) return Number(m[1]) as 1 | 2 | 3 | 4 | 5 | 6;
  if (/^title$/i.test(styleId.trim())) return 1;
  if (/^subtitle$/i.test(styleId.trim())) return 2;
  return undefined;
}

function isMonospaceFont(font?: string): boolean {
  return !!font && /(?:mono|consolas|courier|menlo|fira code|jetbrains|source code)/i.test(font);
}

/** Extracts structured headings, paragraphs, rich runs, lists, merged tables, and embedded images from a `.docx`. */
export async function parseDocxPreview(reader: OfficeZipReader): Promise<OfficeDocxPreview> {
  const rels = await reader.optionalRelationships('word/document.xml');
  const externalLinks = new Map<string, string>();
  if (reader.has('word/_rels/document.xml.rels')) {
    await reader.xml('word/_rels/document.xml.rels', {
      open(tag, a) {
        if (tag === 'Relationship' && a.Id && a.Target && a.TargetMode === 'External' && /^https?:\/\//i.test(a.Target)) {
          externalLinks.set(a.Id, a.Target);
        }
      },
    }).catch(() => {});
  }

  // Parse styles.xml for Heading/Title levels.
  const styleMap = new Map<string, { heading?: 1 | 2 | 3 | 4 | 5 | 6 }>();
  if (reader.has('word/styles.xml')) {
    let curId = '';
    let curName = '';
    let outlineLvl: number | undefined;
    await reader.xml('word/styles.xml', {
      open(tag, a) {
        if (tag === 'style') { curId = a['w:styleId'] ?? a.styleId ?? ''; curName = ''; outlineLvl = undefined; }
        else if (tag === 'name' && curId) curName = a['w:val'] ?? a.val ?? '';
        else if (tag === 'outlineLvl' && curId) {
          const n = Number.parseInt(a['w:val'] ?? a.val ?? '', 10);
          if (Number.isInteger(n) && n >= 0 && n <= 5) outlineLvl = n + 1;
        }
      },
      close(tag) {
        if (tag === 'style' && curId) {
          let heading = outlineLvl as 1 | 2 | 3 | 4 | 5 | 6 | undefined;
          if (!heading) {
            const m = /^heading\s*([1-6])$/i.exec(curName.trim());
            if (m) heading = Number(m[1]) as 1 | 2 | 3 | 4 | 5 | 6;
            else if (/^title$/i.test(curName.trim())) heading = 1;
            else if (/^subtitle$/i.test(curName.trim())) heading = 2;
          }
          if (heading) styleMap.set(curId, { heading });
          curId = '';
        }
      },
    }).catch(() => {});
  }

  // Parse numbering.xml to distinguish bullet vs ordered lists.
  const abstractFmt = new Map<string, 'bullet' | 'ordered'>();
  const numToAbstract = new Map<string, string>();
  if (reader.has('word/numbering.xml')) {
    let curAbstract = '';
    let curNum = '';
    let firstLvl = false;
    await reader.xml('word/numbering.xml', {
      open(tag, a) {
        if (tag === 'abstractNum') { curAbstract = a['w:abstractNumId'] ?? a.abstractNumId ?? ''; firstLvl = false; }
        else if (tag === 'lvl' && curAbstract && !firstLvl) { firstLvl = (a['w:ilvl'] ?? a.ilvl ?? '0') === '0'; }
        else if (tag === 'numFmt' && curAbstract && firstLvl) {
          const val = (a['w:val'] ?? a.val ?? '').toLowerCase();
          abstractFmt.set(curAbstract, val === 'bullet' ? 'bullet' : 'ordered');
        } else if (tag === 'num') curNum = a['w:numId'] ?? a.numId ?? '';
        else if (tag === 'abstractNumId' && curNum) {
          const aid = a['w:val'] ?? a.val ?? '';
          if (aid) numToAbstract.set(curNum, aid);
        }
      },
      close(tag) {
        if (tag === 'abstractNum') curAbstract = '';
        if (tag === 'num') curNum = '';
        if (tag === 'lvl') firstLvl = false;
      },
    }).catch(() => {});
  }

  // First pass: collect raw block descriptors & image rIds to load asynchronously.
  const blocks: DocxBlock[] = [];
  const pendingImages: { img: DocxImage; target: string }[] = [];
  let truncated = false;

  interface RawCell {
    blocks: (DocxParagraph | DocxImage)[];
    colSpan: number;
    vMerge?: 'restart' | 'continue';
    shaded: boolean;
  }
  interface RawRow {
    cells: RawCell[];
    header: boolean;
  }
  interface TableCtx {
    rows: RawRow[];
    curRow?: RawRow;
    curCell?: RawCell;
  }

  const tableStack: TableCtx[] = [];
  let inDocument = false;
  let inParagraph = false;
  let inPPr = false;
  let inNumPr = false;
  let inRun = false;
  let inRPr = false;
  let inText = false;
  let inDrawing = false;
  let curHref: string | undefined;

  let curPara: DocxParagraph | undefined;
  let curNumId = '';
  let curIlvl = 0;
  let curRun: OfficeTextRun | undefined;
  let curRunText = '';
  let curDrawingWidth: number | undefined;
  let curDrawingHeight: number | undefined;
  let curDrawingAlt = '';

  const pushBlock = (block: DocxBlock) => {
    const topTable = tableStack[tableStack.length - 1];
    if (topTable?.curCell) {
      if (block.type === 'paragraph' || block.type === 'image') topTable.curCell.blocks.push(block);
      return;
    }
    if (blocks.length >= MAX_BLOCKS) { truncated = true; return; }
    blocks.push(block);
  };

  const finalizeTable = (ctx: TableCtx): DocxTable => {
    // Resolve vertical merges (vMerge restart -> continue) into rowSpan.
    const gridRows: DocxTable['rows'] = [];
    const activeVMerge = new Map<number, DocxTableCell>();
    for (const rawRow of ctx.rows) {
      let col = 0;
      const outCells: DocxTableCell[] = [];
      for (const rc of rawRow.cells) {
        const span = Math.max(1, rc.colSpan);
        if (rc.vMerge === 'continue') {
          const anchor = activeVMerge.get(col);
          if (anchor) anchor.rowSpan = (anchor.rowSpan ?? 1) + 1;
          col += span;
          continue;
        }
        const cell: DocxTableCell = {
          blocks: rc.blocks,
          ...(span > 1 ? { colSpan: span } : {}),
          ...(rc.shaded ? { shaded: true } : {}),
        };
        if (rc.vMerge === 'restart') activeVMerge.set(col, cell);
        else {
          for (let c = col; c < col + span; c++) activeVMerge.delete(c);
        }
        outCells.push(cell);
        col += span;
      }
      gridRows.push({
        cells: outCells,
        ...(rawRow.header ? { header: true } : {}),
      });
    }
    return { type: 'table', rows: gridRows };
  };

  const flushRun = () => {
    if (!curPara || !curRun) return;
    if (curRunText) {
      if (curPara.runs.length < MAX_RUNS_PER_PARA) {
        curPara.runs.push({ ...curRun, text: curRunText, ...(curHref ? { href: curHref } : {}) });
      }
      curRunText = '';
    }
  };

  await reader.xml('word/document.xml', {
    open(tag, a) {
      if (tag === 'document' || tag === 'body') { inDocument = true; return; }
      if (!inDocument) return;

      if (tag === 'tbl') {
        tableStack.push({ rows: [] });
        return;
      }
      const topTable = tableStack[tableStack.length - 1];
      if (topTable && tag === 'tr') {
        if (topTable.rows.length < MAX_TABLE_ROWS) {
          topTable.curRow = { cells: [], header: false };
          topTable.rows.push(topTable.curRow);
        } else {
          truncated = true;
          topTable.curRow = undefined;
        }
        return;
      }
      if (topTable?.curRow && tag === 'tblHeader') { topTable.curRow.header = true; return; }
      if (topTable?.curRow && tag === 'tc') {
        topTable.curCell = { blocks: [], colSpan: 1, shaded: false };
        topTable.curRow.cells.push(topTable.curCell);
        return;
      }
      if (topTable?.curCell && tag === 'gridSpan') {
        const n = Number.parseInt(a['w:val'] ?? a.val ?? '1', 10);
        if (Number.isInteger(n) && n > 1) topTable.curCell.colSpan = Math.min(n, 32);
        return;
      }
      if (topTable?.curCell && tag === 'vMerge') {
        const v = a['w:val'] ?? a.val;
        topTable.curCell.vMerge = v === 'restart' ? 'restart' : 'continue';
        return;
      }
      if (topTable?.curCell && tag === 'shd') {
        const fill = (a['w:fill'] ?? a.fill ?? '').toLowerCase();
        if (fill && fill !== 'auto' && fill !== 'ffffff' && fill !== 'clear') topTable.curCell.shaded = true;
        return;
      }

      if (tag === 'p') {
        inParagraph = true;
        curPara = { type: 'paragraph', runs: [] };
        curNumId = '';
        curIlvl = 0;
        return;
      }
      if (!inParagraph) return;

      if (tag === 'pPr') { inPPr = true; return; }
      if (inPPr) {
        if (tag === 'pStyle' && curPara) {
          const h = headingFromStyle(a['w:val'] ?? a.val, styleMap);
          if (h) curPara.heading = h;
        } else if (tag === 'jc' && curPara) {
          const align = parseAlign(a['w:val'] ?? a.val);
          if (align) curPara.align = align;
        } else if (tag === 'numPr') inNumPr = true;
        else if (inNumPr && tag === 'ilvl') curIlvl = Math.min(6, Math.max(0, Number.parseInt(a['w:val'] ?? a.val ?? '0', 10) || 0));
        else if (inNumPr && tag === 'numId') curNumId = a['w:val'] ?? a.val ?? '';
        return;
      }

      if (tag === 'hyperlink') {
        const rid = a['r:id'] ?? a.id;
        if (rid) curHref = externalLinks.get(rid);
        return;
      }
      if (tag === 'r') {
        inRun = true;
        curRun = { text: '' };
        curRunText = '';
        return;
      }
      if (!inRun) return;

      if (tag === 'rPr') { inRPr = true; return; }
      if (inRPr && curRun) {
        const val = (a['w:val'] ?? a.val ?? '').toLowerCase();
        const enabled = val !== '0' && val !== 'false' && val !== 'none';
        if (tag === 'b' && enabled) curRun.bold = true;
        else if (tag === 'i' && enabled) curRun.italic = true;
        else if (tag === 'u' && enabled) curRun.underline = true;
        else if ((tag === 'strike' || tag === 'dstrike') && enabled) curRun.strike = true;
        else if (tag === 'color') { const c = parseHexColor(a['w:val'] ?? a.val); if (c) curRun.color = c; }
        else if (tag === 'sz') {
          const hp = Number.parseInt(a['w:val'] ?? a.val ?? '', 10);
          if (Number.isFinite(hp) && hp >= 12 && hp <= 144) curRun.sizePt = hp / 2;
        } else if (tag === 'vertAlign') {
          if (val === 'superscript') curRun.sup = true;
          else if (val === 'subscript') curRun.sub = true;
        } else if (tag === 'rFonts') {
          if (isMonospaceFont(a['w:ascii'] ?? a.ascii ?? a['w:hAnsi'])) curRun.code = true;
        } else if (tag === 'rStyle') {
          if (/code/i.test(val)) curRun.code = true;
        }
        return;
      }

      if (tag === 't') { inText = true; return; }
      if (tag === 'tab') { curRunText += '\t'; return; }
      if (tag === 'br' || tag === 'cr') {
        if ((a['w:type'] ?? a.type) === 'page') {
          flushRun();
          if (curPara && curPara.runs.length) { pushBlock(curPara); curPara = { type: 'paragraph', runs: [] }; }
          pushBlock({ type: 'pageBreak' });
        } else {
          flushRun();
          curPara?.runs.push({ text: '', break: true });
        }
        return;
      }

      if (tag === 'drawing' || tag === 'pict') {
        inDrawing = true;
        curDrawingWidth = undefined;
        curDrawingHeight = undefined;
        curDrawingAlt = '';
        return;
      }
      if (inDrawing) {
        if (tag === 'extent') {
          const cx = Number.parseInt(a.cx ?? '', 10), cy = Number.parseInt(a.cy ?? '', 10);
          if (Number.isFinite(cx) && cx > 0) curDrawingWidth = Math.round(cx / EMU_PER_PX);
          if (Number.isFinite(cy) && cy > 0) curDrawingHeight = Math.round(cy / EMU_PER_PX);
        } else if (tag === 'docPr') {
          curDrawingAlt = a.descr || a.name || '';
        } else if (tag === 'blip' || tag === 'imagedata') {
          const rid = a['r:embed'] ?? a['r:id'] ?? a.embed;
          const target = rid ? rels.get(rid) : undefined;
          if (target) {
            const img: DocxImage = {
              type: 'image',
              dataUrl: '',
              ...(curDrawingAlt ? { alt: curDrawingAlt } : {}),
              ...(curDrawingWidth ? { widthPx: curDrawingWidth } : {}),
              ...(curDrawingHeight ? { heightPx: curDrawingHeight } : {}),
            };
            pendingImages.push({ img, target });
            flushRun();
            if (curPara && curPara.runs.length) { pushBlock(curPara); curPara = { type: 'paragraph', runs: [] }; }
            pushBlock(img);
          }
        }
      }
    },
    text(value) {
      if (inText) curRunText += value;
    },
    close(tag) {
      if (tag === 'body' || tag === 'document') { inDocument = false; return; }
      if (!inDocument) return;
      if (tag === 't') { inText = false; return; }
      if (tag === 'drawing' || tag === 'pict') { inDrawing = false; return; }
      if (tag === 'rPr') { inRPr = false; return; }
      if (tag === 'r') { flushRun(); inRun = false; curRun = undefined; return; }
      if (tag === 'hyperlink') { curHref = undefined; return; }
      if (tag === 'numPr') { inNumPr = false; return; }
      if (tag === 'pPr') { inPPr = false; return; }
      if (tag === 'p') {
        if (curPara) {
          if (curNumId && curNumId !== '0') {
            const aid = numToAbstract.get(curNumId);
            curPara.list = (aid ? abstractFmt.get(aid) : undefined) ?? 'bullet';
            curPara.level = curIlvl;
          }
          if (curPara.runs.length > 0) pushBlock(curPara);
        }
        inParagraph = false;
        curPara = undefined;
        return;
      }
      const topTable = tableStack[tableStack.length - 1];
      if (topTable && tag === 'tc') { topTable.curCell = undefined; return; }
      if (topTable && tag === 'tr') { topTable.curRow = undefined; return; }
      if (topTable && tag === 'tbl') {
        tableStack.pop();
        if (topTable.rows.length > 0) pushBlock(finalizeTable(topTable));
      }
    },
    shouldStop: () => truncated,
  });

  // Resolve embedded images safely within the reader's media budget.
  const loadedCache = new Map<string, string | undefined>();
  for (const item of pendingImages) {
    if (!loadedCache.has(item.target)) {
      loadedCache.set(item.target, await reader.readImageDataUrl(item.target));
    }
    item.img.dataUrl = loadedCache.get(item.target) ?? '';
  }

  const cleanBlocks = blocks.filter(b => b.type !== 'image' || b.dataUrl.length > 0);
  for (const b of cleanBlocks) {
    if (b.type === 'table') {
      for (const r of b.rows) {
        for (const c of r.cells) {
          c.blocks = c.blocks.filter(cb => cb.type !== 'image' || cb.dataUrl.length > 0);
        }
      }
    }
  }
  return { kind: 'docx', blocks: cleanBlocks, truncated };
}
