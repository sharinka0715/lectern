import { StringDecoder } from 'node:string_decoder';
import { diagnostic, summarize } from '../diagnostics';

export type JsonRecord = Record<string, unknown>;

/** Claude Code records each API request in the session's transcript (2.1.300–2.1.341 alike): api-request (about 1.3 KB),
 * api-request-blob (a request message unlike its transcript record: merged turns, reminders, the system prompt; as
 * large as what it holds), api-request-route, api-request-shape. No uuid, nothing Lectern shows: such a line is
 * neither parsed nor kept, and one too long to read is no record missing. Each starts with its type. */
const REQUEST_RECORD = '{"type":"api-request';
export const isRequestRecord = (line: string | Buffer) => typeof line === 'string'
  ? line.startsWith(REQUEST_RECORD) : line.subarray(0, REQUEST_RECORD.length).toString('latin1') === REQUEST_RECORD;

/** A byte-oriented JSONL reader. A trailing partial line belongs to the next read. */
export class JsonlDecoder {
  private decoder = new StringDecoder('utf8');
  private parts: string[] = [];
  private pendingLength = 0;
  private pendingBytes = 0;
  private discarding?: 'request' | 'oversized';
  invalidLines = 0;
  oversizedLines = 0;
  /** Request records passed over (isRequestRecord). */
  requestLines = 0;
  private totalBytes = 0;
  private totalLines = 0;
  private totalRecords = 0;

  get stats() {
    return { totalBytes: this.totalBytes, totalLines: this.totalLines, totalRecords: this.totalRecords,
      pendingBytes: this.pendingBytes, discarding: !!this.discarding,
      invalidLines: this.invalidLines, oversizedLines: this.oversizedLines, requestLines: this.requestLines, maxLineLength: this.maxLineLength };
  }

  constructor(private readonly maxLineLength = 16 * 1024 * 1024) {}

  private clearPending(): void {
    this.parts.length = 0;
    this.pendingLength = this.pendingBytes = 0;
  }

  /** Examine a split prefix just once. Joining or measuring the whole line at every read
   * makes a single large tool result quadratic, even if the caller never reads stats. */
  private append(tail: string): void {
    if (!tail) return;
    const before = this.pendingLength;
    const previous = this.parts.at(-1);
    this.parts.push(tail);
    this.pendingLength += tail.length;
    this.pendingBytes += Buffer.byteLength(tail);
    // A string caller can split a surrogate pair (StringDecoder handles byte callers).
    if (previous && /[\uD800-\uDBFF]$/.test(previous) && /^[\uDC00-\uDFFF]/.test(tail)) this.pendingBytes -= 2;
    if (before < REQUEST_RECORD.length && this.pendingLength >= REQUEST_RECORD.length &&
        isRequestRecord(this.parts.slice(0, -1).join('') + tail.slice(0, REQUEST_RECORD.length - before))) {
      this.discarding = 'request';
    } else if (this.pendingLength > this.maxLineLength) {
      if (diagnostic.enabled) diagnostic.event('jsonl.decoder.skipped', { reason: 'oversized-pending-line',
        line: this.totalLines + 1, content: summarize(this.parts.join('')), limit: this.maxLineLength }, 'warn');
      this.discarding = 'oversized';
      this.oversizedLines++;
    }
    if (this.discarding) this.clearPending();
  }

  reset(): void {
    diagnostic.event('jsonl.decoder.reset', { previous: this.stats });
    this.decoder = new StringDecoder('utf8');
    this.clearPending();
    this.discarding = undefined;
    this.invalidLines = 0;
    this.oversizedLines = 0;
    this.requestLines = 0;
    this.totalBytes = 0;
    this.totalLines = 0;
    this.totalRecords = 0;
  }

  push(chunk: Buffer | string): JsonRecord[] {
    const incoming = diagnostic.enabled ? summarize(chunk) : undefined;
    this.totalBytes += incoming?.bytes ?? Buffer.byteLength(chunk);
    if (this.discarding) {
      const newline = chunk.indexOf('\n');
      if (newline === -1) {
        diagnostic.event('jsonl.decoder.discarding', { incoming, stats: this.stats });
        return [];
      }
      chunk = typeof chunk === 'string' ? chunk.slice(newline + 1) : chunk.subarray(newline + 1);
      // A partial UTF-8 sequence in the discarded bytes cannot cross a newline.
      this.decoder = new StringDecoder('utf8');
      this.totalLines++;
      if (this.discarding === 'request') this.requestLines++;
      this.discarding = undefined;
    }
    const text = typeof chunk === 'string' ? chunk : this.decoder.write(chunk);
    const records: JsonRecord[] = [];
    let start = 0;
    for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', start)) {
      let line = text.slice(start, end);
      if (this.parts.length) {
        this.parts.push(line);
        line = this.parts.join('');
        this.clearPending();
      }
      line = line.trim();
      start = end + 1;
      this.totalLines++;
      if (isRequestRecord(line)) { this.requestLines++; continue; }
      if (line.length > this.maxLineLength) {
        this.oversizedLines++;
        if (diagnostic.enabled) diagnostic.event('jsonl.decoder.skipped', { reason: 'oversized-complete-line', line: this.totalLines, content: summarize(line), limit: this.maxLineLength }, 'warn');
        continue;
      }
      if (!line) continue;
      try {
        const record: unknown = JSON.parse(line);
        if (record && typeof record === 'object' && !Array.isArray(record)) records.push(record as JsonRecord);
        else {
          this.invalidLines++;
          if (diagnostic.enabled) diagnostic.event('jsonl.decoder.skipped', { reason: 'non-object-record', line: this.totalLines, content: summarize(line) }, 'warn');
        }
      } catch {
        this.invalidLines++;
        if (diagnostic.enabled) diagnostic.event('jsonl.decoder.skipped', { reason: 'invalid-json', line: this.totalLines, content: summarize(line) }, 'warn');
      }
    }
    this.append(text.slice(start));
    this.totalRecords += records.length;
    if (incoming) diagnostic.event('jsonl.decoder.chunk', { incoming, decoded: records.length,
      types: records.reduce<Record<string, number>>((counts, record) => { const type = typeof record.type === 'string' ? record.type : 'unknown'; counts[type] = (counts[type] ?? 0) + 1; return counts; }, {}), stats: this.stats });
    return records;
  }
}
