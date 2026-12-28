import { posix, extname } from 'node:path';
import { SaxesParser } from 'saxes';
import { fromBufferPromise, openPromise, type Entry, type ZipFile } from 'yauzl';
import { t } from '../shared/i18n';
import type { OfficePreviewData } from '../shared/office';
import { artifactMediaType } from './artifact-media';
import { parseDocxPreview } from './office-docx';
import { parsePptxPreview } from './office-pptx';
import { parseXlsxPreview } from './office-xlsx';

const xmlLimit = 8 * 1024 * 1024, totalXmlLimit = 24 * 1024 * 1024, textLimit = 256 * 1024;
const mediaItemLimit = 4 * 1024 * 1024, totalMediaLimit = 10 * 1024 * 1024;
const YIELD_BYTES = 128 * 1024;
type Attrs = Record<string, string>;
export interface XmlEvents {
  open?(name: string, attributes: Attrs): void;
  text?(content: string): void;
  close?(name: string): void;
  /** Optional early-stop signal: streaming XML parser destroys the zip stream once the preview bound is hit. */
  shouldStop?(): boolean;
}
export interface OfficeZipReader {
  has(file: string): boolean;
  xml(file: string, events: XmlEvents): Promise<void>;
  optionalRelationships(file: string): Promise<Map<string, string>>;
  readImageDataUrl(file: string): Promise<string | undefined>;
}

const yieldTick = () => new Promise<void>(resolve => setImmediate(resolve));

// Only interpret document text and relationships inside the archive. No XML
// entities, macros, embedded objects, external references or native Office app.
async function streamXmlEntry(
  zip: ZipFile,
  entry: Entry,
  events: XmlEvents,
  budget: { remaining: number },
  maxItem = xmlLimit,
): Promise<void> {
  if (entry.isEncrypted()) throw new Error(t('artifacts.documentBodyMissing'));
  if (!events.shouldStop && (entry.uncompressedSize > maxItem || entry.uncompressedSize > budget.remaining)) {
    throw new Error(t('artifacts.documentBodyTooLarge'));
  }
  const parser = new SaxesParser();
  const local = (name: string) => name.slice(name.indexOf(':') + 1);
  parser.on('doctype', () => { throw new Error(t('artifacts.xmlDoctype')); });
  parser.on('opentag', tag => events.open?.(local(tag.name), tag.attributes));
  parser.on('closetag', tag => events.close?.(local(tag.name)));
  parser.on('text', value => events.text?.(value));
  parser.on('cdata', value => events.text?.(value));

  const stream = await zip.openReadStreamPromise(entry);
  let decoder: TextDecoder | undefined;
  let size = 0;
  let sinceYield = 0;
  let stoppedEarly = false;
  try {
    for await (const raw of stream) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      size += chunk.length;
      if (size > entry.uncompressedSize || size > budget.remaining || size > maxItem) {
        throw new Error(t('artifacts.documentBodyTooLarge'));
      }
      let slice = chunk;
      if (!decoder) {
        const encoding = chunk[0] === 0xff && chunk[1] === 0xfe ? 'utf-16le'
          : chunk[0] === 0xfe && chunk[1] === 0xff ? 'utf-16be' : 'utf-8';
        decoder = new TextDecoder(encoding, { fatal: true });
        if (encoding !== 'utf-8' && chunk.length >= 2) slice = chunk.subarray(2);
      }
      parser.write(decoder.decode(slice, { stream: true }));
      if (events.shouldStop?.()) {
        stoppedEarly = true;
        stream.destroy();
        break;
      }
      sinceYield += chunk.length;
      if (sinceYield >= YIELD_BYTES) {
        sinceYield = 0;
        await yieldTick();
      }
    }
    if (!stoppedEarly && decoder) {
      parser.write(decoder.decode()).close();
    }
  } finally {
    budget.remaining = Math.max(0, budget.remaining - size);
  }
}

async function indexZipEntries(zip: ZipFile): Promise<Map<string, Entry>> {
  if (zip.entryCount > 4096) throw new Error(t('artifacts.tooManyEntries'));
  const files = new Map<string, Entry>();
  for await (const entry of zip.eachEntry()) {
    if (files.has(entry.fileName)) throw new Error(t('artifacts.duplicateEntries'));
    files.set(entry.fileName, entry);
  }
  return files;
}

async function extractOfficeTextFromZip(name: string, zip: ZipFile, files: Map<string, Entry>): Promise<{ text: string; truncated: boolean }> {
  const budget = { remaining: totalXmlLimit };
  let length = 0, truncated = false;
  const parts: string[] = [];
  function append(value: string) {
    if (!value) return;
    const take = Math.min(textLimit - length, value.length);
    if (take) parts.push(take === value.length ? value : value.slice(0, take));
    length += take;
    if (take < value.length) truncated = true;
  }
  async function xml(file: string, events: XmlEvents) {
    const entry = files.get(file);
    if (!entry) throw new Error(t('artifacts.documentBodyMissing'));
    await streamXmlEntry(zip, entry, events, budget);
  }
  async function relationships(file: string) {
    const targets = new Map<string,string>();
    const relFile = posix.join(posix.dirname(file), '_rels', posix.basename(file) + '.rels');
    await xml(relFile, { open(tag, a) {
      if (tag !== 'Relationship' || !a.Id || !a.Target || a.TargetMode === 'External' || /[\\\0?#]|^[a-z]+:/i.test(a.Target)) return;
      const target = a.Target.startsWith('/') ? a.Target.slice(1) : posix.join(posix.dirname(file), a.Target);
      if (files.has(target)) targets.set(a.Id, target);
    } });
    return targets;
  }
  async function paragraphText(file: string) {
    let text = false;
    await xml(file, {
      open(tag) { if (tag === 't') text = true; if (tag === 'tab') append('\t'); if (tag === 'br' || tag === 'cr') append('\n'); },
      text(value) { if (text) append(value); },
      close(tag) { if (tag === 't') text = false; if (tag === 'p' || tag === 'tr') append('\n'); },
      shouldStop: () => truncated,
    });
  }
  const ext = extname(name).toLowerCase();
    if (ext === '.docx') {
      await paragraphText('word/document.xml');
    } else if (ext === '.pptx') {
      const main = 'ppt/presentation.xml', rels = await relationships(main), slides: string[] = [];
      await xml(main, {open(tag, a) { const target = rels.get(a['r:id']); if (tag === 'sldId' && target) slides.push(target); }});
      for (const [i, slide] of slides.entries()) {
        if (truncated) break;
        append(`${t('artifacts.slide', { n: i + 1 })}\n`); await paragraphText(slide); append('\n');
      }
    } else if (ext === '.xlsx') {
      const main = 'xl/workbook.xml', rels = await relationships(main), sheets: {label:string; file:string}[] = [], strings: string[] = [];
      await xml(main, {open(tag, a) { const file = rels.get(a['r:id']); if (tag === 'sheet' && file) sheets.push({ label: a.name, file }); }});
      if (files.has('xl/sharedStrings.xml')) {
        let value = '', reading = false;
        await xml('xl/sharedStrings.xml', {
          open(tag) { if (tag === 'si') value = ''; if (tag === 't') reading = true; },
          text(text) { if (reading) value += text; },
          close(tag) { if (tag === 't') reading = false; if (tag === 'si') strings.push(value); },
        });
      }
      for (const sheet of sheets) {
        if (truncated) break;
        append(sheet.label + '\n');
        let ref = '', type = '', value = '', formula = '', read = '';
        await xml(sheet.file, {
          open(tag, a) {
            if (tag === 'c') { ref = a.r || ''; type = a.t; value = formula = ''; }
            if (['v', 't', 'f'].includes(tag)) read = tag;
          },
          text(text) { if (read === 'f') formula += text; else if (read) value += text; },
          close(tag) {
            if (tag === read) read = '';
            if (tag === 'c') {
              if (type === 's' && /^\d+$/.test(value)) value = strings[Number(value)] ?? '';
              else if (type === 'b') value = value === '1' ? 'TRUE' : 'FALSE';
              if (value || formula) append(`${ref}  ${value || '=' + formula}\t`);
            }
            if (tag === 'row') append('\n');
          },
          shouldStop: () => truncated,
        });
        append('\n');
      }
    } else if (['.odt', '.ods', '.odp'].includes(ext)) {
      let body = false, paragraph = 0;
      await xml('content.xml', {
        open(tag, a) {
          if (tag === 'body') body = true;
          if (!body) return;
          if (tag === 'p' || tag === 'h') paragraph++;
          if (tag === 'tab') append('\t');
          if (tag === 'line-break') append('\n');
          if (tag === 's') append(' '.repeat(Math.max(1, Math.min(256, Number.parseInt(a['text:c'] || '1', 10) || 1))));
        },
        text(text) { if (body && paragraph) append(text); },
        close(tag) { if (body && (tag === 'p' || tag === 'h')) { paragraph--; append('\n'); } if (tag === 'body') body = false; },
        shouldStop: () => truncated,
      });
    } else throw new Error(t('artifacts.unsupportedDocument'));
    return { text: parts.join('').trimEnd(), truncated };
}

export async function extractOfficeText(name: string, bytes: Buffer): Promise<{ text: string; truncated: boolean }> {
  const zip = await fromBufferPromise(bytes, { autoClose: false, strictFileNames: true });
  try {
    const files = await indexZipEntries(zip);
    return await extractOfficeTextFromZip(name, zip, files);
  } finally { zip.close(); }
}

async function extractOfficePreviewFromZip(
  name: string,
  zip: ZipFile,
): Promise<{ text: string; truncated: boolean; office?: OfficePreviewData }> {
  const files = await indexZipEntries(zip);
  const plain = await extractOfficeTextFromZip(name, zip, files);
  const ext = extname(name).toLowerCase();
  if (ext !== '.docx' && ext !== '.xlsx' && ext !== '.pptx') return plain;

  const xmlBudget = { remaining: totalXmlLimit };
  let mediaBudget = totalMediaLimit;

  async function readMediaEntry(file: string): Promise<Buffer> {
    const entry = files.get(file);
    if (!entry || entry.isEncrypted()) throw new Error(t('artifacts.documentBodyMissing'));
    if (entry.uncompressedSize > mediaItemLimit || entry.uncompressedSize > mediaBudget) throw new Error(t('artifacts.documentBodyTooLarge'));
    const stream = await zip.openReadStreamPromise(entry);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > entry.uncompressedSize || size > mediaBudget || size > mediaItemLimit) throw new Error(t('artifacts.documentBodyTooLarge'));
      chunks.push(chunk);
    }
    mediaBudget -= size;
    return Buffer.concat(chunks, size);
  }

  const reader: OfficeZipReader = {
    has: file => files.has(file),
    xml: async (file, events) => {
      const entry = files.get(file);
      if (!entry) throw new Error(t('artifacts.documentBodyMissing'));
      await streamXmlEntry(zip, entry, events, xmlBudget);
    },
    optionalRelationships: async file => {
      const targets = new Map<string, string>();
      const relFile = posix.join(posix.dirname(file), '_rels', posix.basename(file) + '.rels');
      if (!files.has(relFile)) return targets;
      await reader.xml(relFile, {
        open(tag, a) {
          if (tag !== 'Relationship' || !a.Id || !a.Target || a.TargetMode === 'External' || /[\\\0?#]|^[a-z]+:/i.test(a.Target)) return;
          const target = a.Target.startsWith('/') ? a.Target.slice(1) : posix.join(posix.dirname(file), a.Target);
          if (files.has(target)) targets.set(a.Id, target);
        },
      }).catch(() => {});
      return targets;
    },
    readImageDataUrl: async file => {
      if (!files.has(file)) return undefined;
      try {
        const buf = await readMediaEntry(file);
        const mime = artifactMediaType(buf);
        if (!mime || !mime.startsWith('image/')) return undefined;
        return `data:${mime};base64,${buf.toString('base64')}`;
      } catch {
        return undefined;
      }
    },
  };

  try {
    const office = ext === '.docx'
      ? await parseDocxPreview(reader)
      : ext === '.xlsx'
        ? await parseXlsxPreview(reader)
        : await parsePptxPreview(reader);
    const hasRich = office.kind === 'docx'
      ? office.blocks.length > 0
      : office.kind === 'xlsx'
        ? office.sheets.length > 0
        : office.slides.length > 0;
    return hasRich || !plain.text.trim() ? { ...plain, office, truncated: plain.truncated || office.truncated } : plain;
  } catch {
    return plain;
  }
}

/**
 * Extracts both a structured read-only Office preview (`.docx` / `.xlsx` / `.pptx`) and the
 * plain-text fallback from an in-memory buffer.
 */
export async function extractOfficePreview(
  name: string,
  bytes: Buffer,
): Promise<{ text: string; truncated: boolean; office?: OfficePreviewData }> {
  const zip = await fromBufferPromise(bytes, { autoClose: false, strictFileNames: true });
  try {
    return await extractOfficePreviewFromZip(name, zip);
  } finally { zip.close(); }
}

/**
 * Extracts a structured read-only Office preview directly from disk via `yauzl.openPromise`
 * without buffering the entire archive into memory (safe for large `.docx`/`.xlsx`/`.pptx` files).
 */
export async function extractOfficePreviewFromFile(
  name: string,
  filePath: string,
): Promise<{ text: string; truncated: boolean; office?: OfficePreviewData }> {
  const zip = await openPromise(filePath, { autoClose: false, strictFileNames: true });
  try {
    return await extractOfficePreviewFromZip(name, zip);
  } finally { zip.close(); }
}
