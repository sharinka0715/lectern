import type { OfficeSheet, SheetCell, SheetRow } from '../shared/office';

const MAX_ROWS = 1000;
const MAX_COLS = 80;

/** RFC 4180 CSV/TSV parser into the shared `OfficeSheet` model for interactive read-only table preview. */
export function parseDelimitedSheet(text: string, name: string, delimiter: ',' | '\t'): OfficeSheet {
  const rows: SheetRow[] = [];
  let rowCells: SheetCell[] = [];
  let field = '';
  let inQuotes = false;
  let col = 0;
  let row = 0;
  let maxCol = 0;
  let truncatedRows = false;
  let truncatedCols = false;

  const pushCell = () => {
    if (col < MAX_COLS) {
      const value = field;
      if (value !== '') {
        const numeric = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value.trim());
        rowCells.push({ col, value, ...(numeric ? { numeric: true } : {}), ...(row === 0 ? { bold: true } : {}) });
        if (col + 1 > maxCol) maxCol = col + 1;
      } else if (col + 1 > maxCol && row === 0) {
        maxCol = col + 1;
      }
    } else {
      truncatedCols = true;
    }
    field = '';
    col++;
  };

  const pushRow = () => {
    pushCell();
    if (row < MAX_ROWS) {
      rows.push({ row, cells: rowCells });
      row++;
    } else {
      truncatedRows = true;
    }
    rowCells = [];
    col = 0;
  };

  // Strip optional UTF-8 BOM.
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < src.length; i++) {
    if (truncatedRows) break;
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === delimiter) {
      pushCell();
    } else if (ch === '\r') {
      if (src[i + 1] === '\n') i++;
      pushRow();
    } else if (ch === '\n') {
      pushRow();
    } else {
      field += ch;
    }
  }
  if (!truncatedRows && (field !== '' || rowCells.length > 0)) {
    pushRow();
  }
  // Drop trailing empty row caused by final newline if any.
  while (rows.length > 0 && rows[rows.length - 1].cells.length === 0) rows.pop();

  return {
    name,
    rowCount: rows.length,
    colCount: maxCol,
    rows,
    ...(truncatedRows ? { truncatedRows: true } : {}),
    ...(truncatedCols ? { truncatedCols: true } : {}),
  };
}
