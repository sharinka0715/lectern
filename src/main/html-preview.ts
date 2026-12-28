import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { posix } from 'node:path';
import { Readable } from 'node:stream';
import { isSecretArtifactPath, within } from '../backend/artifacts';

export const HTML_PREVIEW_SCHEME = 'lectern-preview';
const TOKEN_PATTERN = /^[a-f0-9]{32}$/;
const ASCII_CONTROL = /[\x00-\x1f\x7f]/;

export interface WorkspaceHtmlPreviewSession {
  kind: 'workspace';
  token: string;
  workspaceId: string;
  workspaceIdentity: string;
  rootAbsolute: string;
  entryAbsolute: string;
  hiddenRoots: string[];
  privacyRoots: string[];
  /** One-shot bytes already read during previewArtifact so initial render avoids a duplicate read. */
  initialEntry?: Buffer;
  /** Optional local or SSH-cached temp file streamed directly for large (> 16 MiB) HTML entries. */
  entryFile?: { path: string; tempFile: boolean };
}

export interface InlineHtmlPreviewSession {
  kind: 'inline';
  token: string;
  entryPath: string;
  bytes: Buffer;
}

export type HtmlPreviewSession = WorkspaceHtmlPreviewSession | InlineHtmlPreviewSession;

export interface WorkspaceHtmlPreviewInput {
  workspaceId: string;
  workspaceIdentity: string;
  rootAbsolute: string;
  entryAbsolute: string;
  hiddenRoots: string[];
  privacyRoots: string[];
  initialEntry?: Buffer;
  entryFile?: { path: string; tempFile: boolean };
}

export type ResolvedPreviewRequest =
  | { ok: false; status: 400 | 403 | 404 }
  | { ok: true; kind: 'inline'; session: InlineHtmlPreviewSession; relativePath: string }
  | { ok: true; kind: 'workspace'; session: WorkspaceHtmlPreviewSession; relativePath: string; absolutePath: string; isEntry: boolean };

export type PreviewResourceResult =
  | { ok: true; bytes: Buffer }
  | { ok: false; status: 403 | 404 | 413 | 500 };

export type PreviewResourceReader = (
  session: WorkspaceHtmlPreviewSession,
  absolutePath: string,
  isEntry: boolean,
) => Promise<PreviewResourceResult>;

export interface FrameNode {
  url?: string;
  origin?: string;
  parent?: FrameNode | null;
}

const PREVIEW_MIMES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.yaml': 'text/plain; charset=utf-8',
  '.yml': 'text/plain; charset=utf-8',
  '.toml': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ogv': 'video/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.pdf': 'application/pdf',
};

export function mimeForPreviewPath(pathname: string): string {
  const ext = posix.extname(pathname).toLowerCase();
  return PREVIEW_MIMES[ext] ?? 'application/octet-stream';
}

function encodeRelativePath(relative: string): string {
  return relative.split('/').filter(Boolean).map(segment => encodeURIComponent(segment)).join('/');
}

/** Extract the 32-hex session token from a lectern-preview:// URL or origin. */
export function previewTokenFromUrl(raw: string | undefined): string | undefined {
  if (!raw || !raw.toLowerCase().startsWith(`${HTML_PREVIEW_SCHEME}://`)) return undefined;
  let url: URL;
  try { url = new URL(raw); } catch { return undefined; }
  if (url.protocol !== `${HTML_PREVIEW_SCHEME}:` || url.port || url.username || url.password) return undefined;
  const token = url.hostname.toLowerCase();
  return TOKEN_PATTERN.test(token) ? token : undefined;
}

/** Find the preview token of any non-top frame in the hierarchy (or worker initiatorOrigin). */
export function previewTokenForFrameChain(frame: FrameNode | null | undefined, initiatorOrigin?: string): string | undefined {
  let cursor: FrameNode | null | undefined = frame;
  let depth = 0;
  while (cursor && cursor.parent !== null && cursor.parent !== undefined && depth++ < 32) {
    const token = previewTokenFromUrl(cursor.url) ?? previewTokenFromUrl(cursor.origin);
    if (token) return token;
    cursor = cursor.parent;
  }
  return previewTokenFromUrl(initiatorOrigin);
}

/**
 * Decide whether a request in Electron's defaultSession is permitted for HTML previews.
 * Main-frame Lectern UI requests stay strictly denied here (handled separately by the offline guard).
 */
export function allowHtmlPreviewRequest(details: {
  url: string;
  resourceType: string;
  isMainWindow: boolean;
  frame?: FrameNode | null;
  initiatorOrigin?: string;
}): boolean {
  if (!details.isMainWindow || details.resourceType === 'mainFrame') return false;
  const lower = details.url.toLowerCase();
  if (lower.startsWith(`${HTML_PREVIEW_SCHEME}:`)) {
    const targetToken = previewTokenFromUrl(details.url);
    if (!targetToken) return false;
    const initiatorToken = previewTokenFromUrl(details.initiatorOrigin);
    if (initiatorToken) return initiatorToken === targetToken;
    const frameToken = previewTokenForFrameChain(details.frame, undefined);
    if (frameToken) {
      // Allow the main app renderer to retarget an existing preview iframe to a fresh token on reload,
      // while blocking any cross-token subresource or subframe navigation initiated by another preview.
      if (details.resourceType === 'subFrame' && details.initiatorOrigin !== undefined && !initiatorToken) return true;
      return frameToken === targetToken;
    }
    return details.resourceType === 'subFrame';
  }
  const requesterToken = previewTokenForFrameChain(details.frame, details.initiatorOrigin);
  if (!requesterToken) return false;
  // External CDNs (https/http) plus data:/blob: resources are allowed by default inside HTML previews.
  return lower.startsWith('https://') || lower.startsWith('http://') || lower.startsWith('data:') || lower.startsWith('blob:');
}

/** Decide how to handle a subframe navigation initiated from an HTML preview frame. */
export function previewFrameNavigation(currentFrameUrl: string | undefined, targetUrl: string): 'allow' | 'external' | 'block' {
  const currentToken = previewTokenFromUrl(currentFrameUrl);
  if (!currentToken) return 'allow';
  if (previewTokenFromUrl(targetUrl) === currentToken) return 'allow';
  let parsed: URL;
  try { parsed = new URL(targetUrl); } catch { return 'block'; }
  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return 'external';
  return 'block';
}

function parsePreviewRelativePath(pathname: string): { ok: true; relativePath: string } | { ok: false; status: 400 | 403 } {
  const rawSegments = pathname.split('/');
  const trailingSlash = pathname.endsWith('/');
  const decoded: string[] = [];
  for (const segment of rawSegments) {
    if (!segment) continue;
    let value: string;
    try { value = decodeURIComponent(segment); } catch { return { ok: false, status: 400 }; }
    if (!value || ASCII_CONTROL.test(value) || value.includes('/') || value.includes('\\')) return { ok: false, status: 400 };
    if (value === '.' || value === '..') return { ok: false, status: 403 };
    decoded.push(value);
  }
  if (!decoded.length || trailingSlash) decoded.push('index.html');
  return { ok: true, relativePath: decoded.join('/') };
}

function byteResponse(bytes: Buffer, contentType: string, method: string, rangeHeader: string | null): Response {
  const headers = new Headers({
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Accept-Ranges': 'bytes',
  });
  if (rangeHeader) {
    const match = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader.trim());
    if (match) {
      const start = Number(match[1]);
      const requestedEnd = match[2] ? Number(match[2]) : bytes.length - 1;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) || start >= bytes.length || requestedEnd < start) {
        headers.set('Content-Range', `bytes */${bytes.length}`);
        return new Response(null, { status: 416, headers });
      }
      const end = Math.min(requestedEnd, bytes.length - 1);
      const slice = bytes.subarray(start, end + 1);
      headers.set('Content-Range', `bytes ${start}-${end}/${bytes.length}`);
      headers.set('Content-Length', String(slice.length));
      return new Response(method === 'HEAD' ? null : new Uint8Array(slice), { status: 206, headers });
    }
  }
  headers.set('Content-Length', String(bytes.length));
  return new Response(method === 'HEAD' ? null : new Uint8Array(bytes), { status: 200, headers });
}

async function fileResponse(filePath: string, contentType: string, method: string, rangeHeader: string | null): Promise<Response> {
  let fileSize: number;
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return new Response(null, { status: 404 });
    fileSize = info.size;
  } catch { return new Response(null, { status: 404 }); }
  const headers = new Headers({
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Accept-Ranges': 'bytes',
  });
  if (rangeHeader) {
    const match = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader.trim());
    if (match) {
      const start = Number(match[1]);
      const requestedEnd = match[2] ? Number(match[2]) : fileSize - 1;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) || start >= fileSize || requestedEnd < start) {
        headers.set('Content-Range', `bytes */${fileSize}`);
        return new Response(null, { status: 416, headers });
      }
      const end = Math.min(requestedEnd, fileSize - 1);
      headers.set('Content-Range', `bytes ${start}-${end}/${fileSize}`);
      headers.set('Content-Length', String(end - start + 1));
      const body = method === 'HEAD' ? null : Readable.toWeb(createReadStream(filePath, { start, end, highWaterMark: 256 * 1024 })) as unknown as ReadableStream<Uint8Array>;
      return new Response(body, { status: 206, headers });
    }
  }
  headers.set('Content-Length', String(fileSize));
  if (method === 'HEAD' || fileSize === 0) return new Response(method === 'HEAD' ? null : new Uint8Array(0), { status: 200, headers });
  const body = Readable.toWeb(createReadStream(filePath, { start: 0, end: fileSize - 1, highWaterMark: 256 * 1024 })) as unknown as ReadableStream<Uint8Array>;
  return new Response(body, { status: 200, headers });
}

/**
 * Bounded per-window registry mapping random cross-origin preview tokens (`lectern-preview://<token>/...`)
 * to either a workspace/file directory root or an inline message attachment buffer.
 */
export class HtmlPreviewRegistry {
  private readonly sessions = new Map<string, HtmlPreviewSession>();
  constructor(private readonly maxSessions = 64) {}

  private cleanupSession(session: HtmlPreviewSession | undefined) {
    if (session?.kind === 'workspace' && session.entryFile?.tempFile) {
      void rm(session.entryFile.path, { force: true }).catch(() => {});
    }
  }

  clear() {
    for (const session of this.sessions.values()) this.cleanupSession(session);
    this.sessions.clear();
  }

  private remember(session: HtmlPreviewSession) {
    this.sessions.set(session.token, session);
    while (this.sessions.size > this.maxSessions) {
      const oldest = this.sessions.keys().next().value;
      if (oldest === undefined) break;
      this.cleanupSession(this.sessions.get(oldest));
      this.sessions.delete(oldest);
    }
  }

  registerWorkspace(input: WorkspaceHtmlPreviewInput): string {
    const rootAbsolute = posix.resolve(input.rootAbsolute);
    const entryAbsolute = posix.resolve(input.entryAbsolute);
    if (!within(entryAbsolute, rootAbsolute)) throw new Error('HTML preview entry must be inside its root.');
    const relative = posix.relative(rootAbsolute, entryAbsolute);
    if (!relative || relative === '.' || relative.startsWith('..')) throw new Error('HTML preview entry path is invalid.');
    const token = randomBytes(16).toString('hex');
    this.remember({
      kind: 'workspace',
      token,
      workspaceId: input.workspaceId,
      workspaceIdentity: input.workspaceIdentity,
      rootAbsolute,
      entryAbsolute,
      hiddenRoots: [...input.hiddenRoots],
      privacyRoots: [...input.privacyRoots],
      initialEntry: input.initialEntry,
      entryFile: input.entryFile,
    });
    return `${HTML_PREVIEW_SCHEME}://${token}/${encodeRelativePath(relative)}`;
  }

  registerInline(name: string, bytes: Buffer): string {
    const safeName = posix.basename(name.replace(/\\/g, '/')).replace(ASCII_CONTROL, '') || 'index.html';
    const token = randomBytes(16).toString('hex');
    this.remember({ kind: 'inline', token, entryPath: safeName, bytes });
    return `${HTML_PREVIEW_SCHEME}://${token}/${encodeURIComponent(safeName)}`;
  }

  resolveRequest(rawUrl: string): ResolvedPreviewRequest {
    const token = previewTokenFromUrl(rawUrl);
    if (!token) return { ok: false, status: 400 };
    const session = this.sessions.get(token);
    if (!session) return { ok: false, status: 404 };
    // Touch LRU order.
    this.sessions.delete(token);
    this.sessions.set(token, session);
    let url: URL;
    try { url = new URL(rawUrl); } catch { return { ok: false, status: 400 }; }
    const rawPathMatch = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^?#]*)/i.exec(rawUrl);
    if (!rawPathMatch) return { ok: false, status: 400 };
    const parsed = parsePreviewRelativePath(rawPathMatch[1] || url.pathname);
    if (!parsed.ok) return parsed;
    const { relativePath } = parsed;
    if (session.kind === 'inline') {
      return relativePath === session.entryPath
        ? { ok: true, kind: 'inline', session, relativePath }
        : { ok: false, status: 404 };
    }
    const absolutePath = posix.resolve(session.rootAbsolute, relativePath);
    if (!within(absolutePath, session.rootAbsolute)) return { ok: false, status: 403 };
    const isEntry = absolutePath === session.entryAbsolute;
    if (!isEntry) {
      if (session.rootAbsolute === '/') return { ok: false, status: 403 };
      if (isSecretArtifactPath(relativePath)) return { ok: false, status: 403 };
      const lowerAbs = absolutePath.toLowerCase();
      const lowerEntry = session.entryAbsolute.toLowerCase();
      const blockedRoot = (root: string) => {
        const lowerRoot = root.toLowerCase();
        return within(lowerAbs, lowerRoot) && !within(lowerEntry, lowerRoot);
      };
      if (session.hiddenRoots.some(blockedRoot) || session.privacyRoots.some(blockedRoot)) {
        return { ok: false, status: 403 };
      }
    }
    return { ok: true, kind: 'workspace', session, relativePath, absolutePath, isEntry };
  }

  async handleRequest(request: Request, readResource: PreviewResourceReader): Promise<Response> {
    const method = request.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    const resolved = this.resolveRequest(request.url);
    if (!resolved.ok) return new Response(null, { status: resolved.status });
    const contentType = mimeForPreviewPath(resolved.relativePath);
    const range = request.headers.get('range');
    if (resolved.kind === 'inline') {
      return byteResponse(resolved.session.bytes, contentType, method, range);
    }
    if (resolved.isEntry && resolved.session.entryFile) {
      return fileResponse(resolved.session.entryFile.path, contentType, method, range);
    }
    if (resolved.isEntry && resolved.session.initialEntry) {
      const bytes = resolved.session.initialEntry;
      resolved.session.initialEntry = undefined;
      return byteResponse(bytes, contentType, method, range);
    }
    try {
      const resource = await readResource(resolved.session, resolved.absolutePath, resolved.isEntry);
      if (!resource.ok) return new Response(null, { status: resource.status });
      return byteResponse(resource.bytes, contentType, method, range);
    } catch {
      return new Response(null, { status: 500 });
    }
  }
}
