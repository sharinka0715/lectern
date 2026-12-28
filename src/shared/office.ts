/**
 * Structured read-only preview models for Office documents (`.docx`, `.xlsx`, `.pptx`)
 * extracted securely in the backend from OOXML archives (no macros, no external refs, no HTML eval).
 */

export interface OfficeTextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  sup?: boolean;
  sub?: boolean;
  color?: string;
  sizePt?: number;
  href?: string;
  break?: boolean;
}

export type OfficeAlign = 'left' | 'center' | 'right' | 'justify';

export interface DocxParagraph {
  type: 'paragraph';
  heading?: 1 | 2 | 3 | 4 | 5 | 6;
  align?: OfficeAlign;
  list?: 'bullet' | 'ordered';
  level?: number;
  runs: OfficeTextRun[];
}

export interface DocxTableCell {
  blocks: (DocxParagraph | DocxImage)[];
  colSpan?: number;
  rowSpan?: number;
  shaded?: boolean;
}

export interface DocxTable {
  type: 'table';
  rows: { cells: DocxTableCell[]; header?: boolean }[];
}

export interface DocxImage {
  type: 'image';
  dataUrl: string;
  alt?: string;
  widthPx?: number;
  heightPx?: number;
}

export interface DocxPageBreak {
  type: 'pageBreak';
}

export type DocxBlock = DocxParagraph | DocxTable | DocxImage | DocxPageBreak;

export interface OfficeDocxPreview {
  kind: 'docx';
  blocks: DocxBlock[];
  truncated: boolean;
}

export interface SheetCell {
  /** Column index (0-based). */
  col: number;
  value: string;
  formula?: string;
  numeric?: boolean;
  bold?: boolean;
  align?: OfficeAlign;
  rowSpan?: number;
  colSpan?: number;
  /** True when this cell is covered by an earlier merged anchor cell. */
  covered?: boolean;
}

export interface SheetRow {
  /** Row index (0-based). */
  row: number;
  cells: SheetCell[];
}

export interface OfficeSheet {
  name: string;
  colCount: number;
  rowCount: number;
  rows: SheetRow[];
  colWidths?: number[];
  truncatedRows?: boolean;
  truncatedCols?: boolean;
}

export interface OfficeXlsxPreview {
  kind: 'xlsx';
  sheets: OfficeSheet[];
  truncated: boolean;
}

export interface SlideBox {
  /** Position & size in percentages (0..100) relative to slide canvas. */
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PptxTextParagraph {
  align?: OfficeAlign;
  bullet?: boolean;
  level?: number;
  runs: OfficeTextRun[];
}

export interface PptxTextElement {
  type: 'text';
  box?: SlideBox;
  role?: 'title' | 'subtitle' | 'body' | 'footer';
  fill?: string;
  border?: string;
  paragraphs: PptxTextParagraph[];
}

export interface PptxImageElement {
  type: 'image';
  box?: SlideBox;
  dataUrl: string;
  alt?: string;
}

export interface PptxTableElement {
  type: 'table';
  box?: SlideBox;
  rows: { cells: { text: string; colSpan?: number; rowSpan?: number; bold?: boolean; shaded?: boolean }[] }[];
}

export type PptxElement = PptxTextElement | PptxImageElement | PptxTableElement;

export interface PptxSlide {
  index: number;
  background?: string;
  elements: PptxElement[];
  notes?: string;
}

export interface OfficePptxPreview {
  kind: 'pptx';
  /** Aspect ratio (width / height), e.g. 16/9 or 4/3. */
  aspectRatio: number;
  /** Slide width in points (for proportional font scaling). */
  widthPt: number;
  slides: PptxSlide[];
  truncated: boolean;
}

export type OfficePreviewData = OfficeDocxPreview | OfficeXlsxPreview | OfficePptxPreview;
