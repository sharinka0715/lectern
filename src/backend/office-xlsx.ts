import type { OfficeAlign, OfficeSheet, OfficeXlsxPreview, SheetCell, SheetRow } from '../shared/office';
import type { OfficeZipReader } from './office-preview';

const MAX_SHEETS = 24;
const MAX_ROWS = 1000;
const MAX_COLS = 80;
const BUILTIN_DATE_FMTS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function colLettersToIndex(letters: string): number {
  let index = 0;
  for (let i = 0; i < letters.length; i++) {
    index = index * 26 + (letters.charCodeAt(i) - 64);
  }
  return index - 1;
}

function parseCellRef(ref: string): { row: number; col: number } | undefined {
  const m = /^([A-Z]{1,3})(\d+)$/.exec(ref.toUpperCase());
  if (!m) return undefined;
  return { col: colLettersToIndex(m[1]), row: Number.parseInt(m[2], 10) - 1 };
}

function formatExcelDate(serial: number, includeTime: boolean): string {
  // Excel 1900 epoch (adjusting for Excel's historic 1900-02-29 leap year bug).
  const days = serial >= 60 ? serial - 1 : serial;
  const ms = Date.UTC(1899, 11, 31) + Math.round(days * 86_400_000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(serial);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  if (!includeTime) return `${yyyy}-${mm}-${dd}`;
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
}

function isDateFormatCode(code: string): boolean {
  const clean = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
  return /[ymdhs]/i.test(clean) && !/[#0?]/.test(clean);
}

function formatNumber(raw: string): string {
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  // Avoid floating-point noise like 0.30000000000000004 from IEEE-754 storage in XLSX XML.
  if (Math.abs(n) >= 1e-6 && Math.abs(n) < 1e12 && !Number.isInteger(n)) {
    return String(Number(n.toPrecision(12)));
  }
  return String(n);
}

interface StyleMeta {
  bold: boolean;
  date: boolean;
  dateTime: boolean;
  align?: OfficeAlign;
}

/** Extracts multi-sheet structured spreadsheet data (cells, merges, styles, dates, formulas) from `.xlsx`. */
export async function parseXlsxPreview(reader: OfficeZipReader): Promise<OfficeXlsxPreview> {
  const main = 'xl/workbook.xml';
  const rels = await reader.optionalRelationships(main);
  const sheetDefs: { name: string; file: string }[] = [];
  await reader.xml(main, {
    open(tag, a) {
      const target = rels.get(a['r:id'] ?? a.id ?? '');
      if (tag === 'sheet' && target && sheetDefs.length < MAX_SHEETS) {
        sheetDefs.push({ name: a.name || `Sheet ${sheetDefs.length + 1}`, file: target });
      }
    },
  });

  // Shared strings table.
  const sharedStrings: string[] = [];
  if (reader.has('xl/sharedStrings.xml')) {
    let cur = '';
    let reading = false;
    await reader.xml('xl/sharedStrings.xml', {
      open(tag) { if (tag === 'si') cur = ''; if (tag === 't') reading = true; },
      text(v) { if (reading) cur += v; },
      close(tag) { if (tag === 't') reading = false; if (tag === 'si') sharedStrings.push(cur); },
    }).catch(() => {});
  }

  // Cell styles (bold fonts, date number formats, horizontal alignment).
  const cellStyles: StyleMeta[] = [];
  if (reader.has('xl/styles.xml')) {
    const customNumFmts = new Map<number, string>();
    const fontBold: boolean[] = [];
    let inFonts = false, curFontBold = false;
    let inCellXfs = false;
    let curStyle: StyleMeta | undefined;
    await reader.xml('xl/styles.xml', {
      open(tag, a) {
        if (tag === 'numFmt') {
          const id = Number.parseInt(a.numFmtId ?? '', 10);
          if (Number.isInteger(id) && a.formatCode) customNumFmts.set(id, a.formatCode);
        } else if (tag === 'fonts') inFonts = true;
        else if (inFonts && tag === 'font') curFontBold = false;
        else if (inFonts && tag === 'b' && a.val !== '0' && a.val !== 'false') curFontBold = true;
        else if (tag === 'cellXfs') inCellXfs = true;
        else if (inCellXfs && tag === 'xf') {
          const fontId = Number.parseInt(a.fontId ?? '0', 10);
          const numFmtId = Number.parseInt(a.numFmtId ?? '0', 10);
          const customCode = customNumFmts.get(numFmtId);
          const date = BUILTIN_DATE_FMTS.has(numFmtId) || (!!customCode && isDateFormatCode(customCode));
          const dateTime = numFmtId === 22 || (!!customCode && /[hs]/i.test(customCode));
          curStyle = { bold: !!fontBold[fontId], date, dateTime };
          cellStyles.push(curStyle);
        } else if (inCellXfs && curStyle && tag === 'alignment') {
          const h = a.horizontal;
          if (h === 'left' || h === 'center' || h === 'right' || h === 'justify') curStyle.align = h;
        }
      },
      close(tag) {
        if (tag === 'fonts') inFonts = false;
        if (inFonts && tag === 'font') fontBold.push(curFontBold);
        if (tag === 'cellXfs') inCellXfs = false;
        if (tag === 'xf') curStyle = undefined;
      },
    }).catch(() => {});
  }

  let anyTruncated = false;
  const sheets: OfficeSheet[] = [];

  for (const def of sheetDefs) {
    if (!reader.has(def.file)) continue;
    const rowMap = new Map<number, Map<number, SheetCell>>();
    const merges: { r1: number; c1: number; r2: number; c2: number }[] = [];
    const colWidths: number[] = [];
    let maxRow = -1, maxCol = -1;
    let truncatedRows = false, truncatedCols = false;

    let curRowIdx = -1;
    let curColIdx = -1;
    let cellType = '';
    let cellStyleIdx = -1;
    let rawVal = '';
    let inlineVal = '';
    let formula = '';
    let reading: '' | 'v' | 't' | 'f' = '';
    let inInlineStr = false;

    await reader.xml(def.file, {
      open(tag, a) {
        if (tag === 'col') {
          const min = Math.max(1, Number.parseInt(a.min ?? '1', 10)) - 1;
          const max = Math.min(MAX_COLS, Number.parseInt(a.max ?? String(min + 1), 10)) - 1;
          const w = Number.parseFloat(a.width ?? '');
          if (Number.isFinite(w) && w > 0) {
            const px = Math.round(Math.min(360, Math.max(48, w * 7.5 + 12)));
            for (let c = min; c <= max && c < MAX_COLS; c++) colWidths[c] = px;
          }
          return;
        }
        if (tag === 'mergeCell' && a.ref) {
          const [startStr, endStr] = a.ref.split(':');
          const s = startStr ? parseCellRef(startStr) : undefined;
          const e = endStr ? parseCellRef(endStr) : undefined;
          if (s && e && s.row < MAX_ROWS && s.col < MAX_COLS) {
            merges.push({ r1: s.row, c1: s.col, r2: Math.min(e.row, MAX_ROWS - 1), c2: Math.min(e.col, MAX_COLS - 1) });
          }
          return;
        }
        if (tag === 'row') {
          const r = a.r ? Number.parseInt(a.r, 10) - 1 : curRowIdx + 1;
          curRowIdx = r;
          curColIdx = -1;
          if (curRowIdx >= MAX_ROWS) truncatedRows = true;
          return;
        }
        if (tag === 'c') {
          const parsed = a.r ? parseCellRef(a.r) : undefined;
          if (parsed) { curRowIdx = parsed.row; curColIdx = parsed.col; }
          else curColIdx += 1;
          if (curRowIdx >= MAX_ROWS) { truncatedRows = true; return; }
          if (curColIdx >= MAX_COLS) { truncatedCols = true; return; }
          cellType = a.t ?? '';
          cellStyleIdx = a.s !== undefined ? Number.parseInt(a.s, 10) : -1;
          rawVal = inlineVal = formula = '';
          reading = '';
          inInlineStr = false;
          return;
        }
        if (tag === 'is') inInlineStr = true;
        if (tag === 'v' || tag === 'f' || (tag === 't' && inInlineStr)) reading = tag;
      },
      text(v) {
        if (reading === 'v') rawVal += v;
        else if (reading === 't') inlineVal += v;
        else if (reading === 'f') formula += v;
      },
      close(tag) {
        if (tag === reading) reading = '';
        if (tag === 'is') inInlineStr = false;
        if (tag === 'c') {
          if (curRowIdx < 0 || curRowIdx >= MAX_ROWS || curColIdx < 0 || curColIdx >= MAX_COLS) return;
          const style = cellStyleIdx >= 0 ? cellStyles[cellStyleIdx] : undefined;
          let value = '';
          let numeric = false;
          if (cellType === 's') {
            const idx = Number.parseInt(rawVal, 10);
            value = Number.isInteger(idx) ? (sharedStrings[idx] ?? '') : '';
          } else if (cellType === 'inlineStr') {
            value = inlineVal;
          } else if (cellType === 'b') {
            value = rawVal === '1' ? 'TRUE' : 'FALSE';
          } else if (cellType === 'str' || cellType === 'e') {
            value = rawVal;
          } else if (rawVal !== '') {
            const num = Number(rawVal);
            if (style?.date && Number.isFinite(num) && num > 0 && num < 2958466) {
              value = formatExcelDate(num, style.dateTime);
            } else {
              value = formatNumber(rawVal);
              numeric = Number.isFinite(num);
            }
          }
          if (value !== '' || formula !== '') {
            let cells = rowMap.get(curRowIdx);
            if (!cells) { cells = new Map(); rowMap.set(curRowIdx, cells); }
            cells.set(curColIdx, {
              col: curColIdx,
              value: value || (formula ? `=${formula}` : ''),
              ...(formula ? { formula: `=${formula}` } : {}),
              ...(numeric ? { numeric: true } : {}),
              ...(style?.bold ? { bold: true } : {}),
              ...(style?.align ? { align: style.align } : {}),
            });
            if (curRowIdx > maxRow) maxRow = curRowIdx;
            if (curColIdx > maxCol) maxCol = curColIdx;
          }
        }
      },
      shouldStop: () => truncatedRows,
    });

    // Apply merged cells (attach rowSpan/colSpan to anchor, mark covered cells).
    for (const m of merges) {
      if (m.r1 > maxRow && m.r2 > maxRow) continue;
      if (m.r2 > maxRow) maxRow = m.r2;
      if (m.c2 > maxCol) maxCol = m.c2;
      let anchorRow = rowMap.get(m.r1);
      if (!anchorRow) { anchorRow = new Map(); rowMap.set(m.r1, anchorRow); }
      const existing = anchorRow.get(m.c1) ?? { col: m.c1, value: '' };
      if (m.r2 > m.r1) existing.rowSpan = m.r2 - m.r1 + 1;
      if (m.c2 > m.c1) existing.colSpan = m.c2 - m.c1 + 1;
      anchorRow.set(m.c1, existing);
      for (let r = m.r1; r <= m.r2; r++) {
        let rm = rowMap.get(r);
        if (!rm) { rm = new Map(); rowMap.set(r, rm); }
        for (let c = m.c1; c <= m.c2; c++) {
          if (r === m.r1 && c === m.c1) continue;
          rm.set(c, { col: c, value: '', covered: true });
        }
      }
    }

    const rowCount = maxRow + 1;
    const colCount = maxCol + 1;
    const rows: SheetRow[] = [];
    for (let r = 0; r < rowCount; r++) {
      const rm = rowMap.get(r);
      const cells = rm ? [...rm.values()].sort((a, b) => a.col - b.col) : [];
      rows.push({ row: r, cells });
    }
    if (truncatedRows || truncatedCols) anyTruncated = true;
    sheets.push({
      name: def.name,
      rowCount,
      colCount,
      rows,
      ...(colWidths.length ? { colWidths: colWidths.slice(0, Math.max(colCount, 1)) } : {}),
      ...(truncatedRows ? { truncatedRows: true } : {}),
      ...(truncatedCols ? { truncatedCols: true } : {}),
    });
  }

  return { kind: 'xlsx', sheets, truncated: anyTruncated };
}
