import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { posix } from 'node:path';
import { Readable } from 'node:stream';
import { previewTokenForFrameChain, type FrameNode } from './html-preview';

export const MEDIA_PREVIEW_SCHEME = 'lectern-media';
const TOKEN_PATTERN = /^[a-f0-9]{32}$/;
const ASCII_CONTROL = /[\x00-\x1f\x7f]/;
const STREAM_CHUNK_BYTES = 256 * 1024;
const ALLOWED_RESOURCE_TYPES = new Set(['image', 'media', 'subFrame', 'xhr', 'other']);

export interface MediaPreviewEntry {
  token: string;
  workspaceId: string;
  workspaceIdentity: string;
  filePath: string;
  fileName: string;
  size: number;
  mime: string;
  tempFile: boolean;
}

export interface MediaPreviewRegisterInput {
  workspaceId: string;
  workspaceIdentity: string;
  filePath: string;
  fileName: string;
  size: number;
  mime: string;
}

export function mediaTokenFromUrl(raw: string | undefined): string | undefined {
  if (!raw || !raw.toLowerCase().startsWith(`${MEDIA_PREVIEW_SCHEME}://`)) return undefined;
  let url: URL;
  try { url = new URL(raw); } catch { return undefined; }
  if (url.protocol !== `${MEDIA_PREVIEW_SCHEME}:` || url.port || url.username || url.password) return undefined;
  const token = url.hostname.toLowerCase();
  return TOKEN_PATTERN.test(token) ? token : undefined;
}

/**
 * Allows managed Lectern windows to stream registered media previews via `lectern-media://`,
 * while keeping sandboxed HTML preview frames isolated from media tokens.
 */
export function allowMediaPreviewRequest(details: {
  url: string;
  resourceType: string;
  isMainWindow: boolean;
  frame?: FrameNode | null;
  initiatorOrigin?: string;
}): boolean {
  if (!details.isMainWindow || details.resourceType === 'mainFrame') return false;
  if (!ALLOWED_RESOURCE_TYPES.has(details.resourceType)) return false;
  if (!mediaTokenFromUrl(details.url)) return false;
  // Never allow sandboxed HTML preview frames (which may run untrusted scripts) to read media tokens.
  if (previewTokenForFrameChain(details.frame, details.initiatorOrigin)) return false;
  return true;
}

function safeFileName(name: string): string {
  return posix.basename(name.replace(/\\/g, '/')).replace(ASCII_CONTROL, '') || 'media';
}

function parseSingleRange(rangeHeader: string, totalSize: number): { start: number; end: number } | 'invalid' | undefined {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return undefined;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return 'invalid';
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0 || totalSize <= 0) return 'invalid';
    return { start: Math.max(0, totalSize - suffix), end: totalSize - 1 };
  }
  const start = Number(rawStart);
  const requestedEnd = rawEnd ? Number(rawEnd) : totalSize - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) || start < 0 || start >= totalSize || requestedEnd < start) {
    return 'invalid';
  }
  return { start, end: Math.min(requestedEnd, totalSize - 1) };
}

function fileStreamBody(filePath: string, start: number, end: number): ReadableStream<Uint8Array> {
  const stream = createReadStream(filePath, { start, end, highWaterMark: STREAM_CHUNK_BYTES });
  return Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>;
}

/**
 * Bounded LRU registry for zero-copy streaming previews (`lectern-media://<token>/<name>`).
 * Local files stream straight from disk via `createReadStream`; SSH large files stream from
 * private temporary files that are deleted automatically on eviction, reset, or app shutdown.
 */
export class MediaPreviewRegistry {
  private readonly entries = new Map<string, MediaPreviewEntry>();
  private readonly maxEntries: number;
  private readonly maxTempFiles: number;
  private readonly maxTempBytes: number;
  private readonly pendingRemovals = new Set<Promise<void>>();

  constructor(options: { maxEntries?: number; maxTempFiles?: number; maxTempBytes?: number } = {}) {
    this.maxEntries = options.maxEntries ?? 32;
    this.maxTempFiles = options.maxTempFiles ?? 6;
    this.maxTempBytes = options.maxTempBytes ?? 512 * 1024 * 1024;
  }

  private removeFile(filePath: string) {
    const task = rm(filePath, { force: true }).catch(() => {});
    this.pendingRemovals.add(task);
    void task.finally(() => this.pendingRemovals.delete(task));
  }

  private evictEntry(token: string) {
    const entry = this.entries.get(token);
    if (!entry) return;
    this.entries.delete(token);
    if (entry.tempFile) this.removeFile(entry.filePath);
  }

  private trim() {
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.evictEntry(oldest);
    }
    let tempCount = 0;
    let tempBytes = 0;
    const tempTokens: string[] = [];
    for (const entry of this.entries.values()) {
      if (!entry.tempFile) continue;
      tempCount++;
      tempBytes += entry.size;
      tempTokens.push(entry.token);
    }
    // Always keep the newest temp entry so a single large SSH preview isn't evicted on registration.
    for (let i = 0; i < tempTokens.length - 1 && (tempCount > this.maxTempFiles || tempBytes > this.maxTempBytes); i++) {
      const token = tempTokens[i];
      const entry = this.entries.get(token);
      if (!entry) continue;
      tempCount--;
      tempBytes -= entry.size;
      this.evictEntry(token);
    }
  }

  private register(input: MediaPreviewRegisterInput, tempFile: boolean): string {
    const token = randomBytes(16).toString('hex');
    const fileName = safeFileName(input.fileName);
    this.entries.set(token, {
      token,
      workspaceId: input.workspaceId,
      workspaceIdentity: input.workspaceIdentity,
      filePath: input.filePath,
      fileName,
      size: input.size,
      mime: input.mime,
      tempFile,
    });
    this.trim();
    return `${MEDIA_PREVIEW_SCHEME}://${token}/${encodeURIComponent(fileName)}`;
  }

  registerLocal(input: MediaPreviewRegisterInput): string {
    return this.register(input, false);
  }

  registerTemp(input: MediaPreviewRegisterInput): string {
    return this.register(input, true);
  }

  async clear(): Promise<void> {
    for (const entry of this.entries.values()) {
      if (entry.tempFile) this.removeFile(entry.filePath);
    }
    this.entries.clear();
    await Promise.all([...this.pendingRemovals]);
  }

  async handleRequest(
    request: Request,
    verifyWorkspace?: (entry: MediaPreviewEntry) => boolean,
  ): Promise<Response> {
    const method = request.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    const token = mediaTokenFromUrl(request.url);
    if (!token) return new Response(null, { status: 400 });
    const entry = this.entries.get(token);
    if (!entry) return new Response(null, { status: 404 });
    if (verifyWorkspace && !verifyWorkspace(entry)) return new Response(null, { status: 404 });
    // Refresh LRU order.
    this.entries.delete(token);
    this.entries.set(token, entry);

    let fileSize: number;
    try {
      const info = await stat(entry.filePath);
      if (!info.isFile()) return new Response(null, { status: 404 });
      fileSize = info.size;
    } catch {
      return new Response(null, { status: 404 });
    }

    const headers = new Headers({
      'Content-Type': entry.mime,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Accept-Ranges': 'bytes',
    });

    const rangeHeader = request.headers.get('range');
    if (rangeHeader) {
      const parsed = parseSingleRange(rangeHeader, fileSize);
      if (parsed === 'invalid') {
        headers.set('Content-Range', `bytes */${fileSize}`);
        return new Response(null, { status: 416, headers });
      }
      if (parsed) {
        const length = parsed.end - parsed.start + 1;
        headers.set('Content-Range', `bytes ${parsed.start}-${parsed.end}/${fileSize}`);
        headers.set('Content-Length', String(length));
        return new Response(
          method === 'HEAD' ? null : fileStreamBody(entry.filePath, parsed.start, parsed.end),
          { status: 206, headers },
        );
      }
    }

    headers.set('Content-Length', String(fileSize));
    if (method === 'HEAD' || fileSize === 0) {
      return new Response(method === 'HEAD' ? null : new Uint8Array(0), { status: 200, headers });
    }
    return new Response(fileStreamBody(entry.filePath, 0, fileSize - 1), { status: 200, headers });
  }
}
