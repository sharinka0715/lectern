import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Copy, Download, Image as ImageIcon, ImageOff, Maximize2, Minimize2, Minus, Plus, X } from 'lucide-react';
import { showContextMenu } from './ContextMenu';
import type { ArtifactPreview, MessageAttachment } from '../shared/types';
import { useArtifactResolution, useArtifactScope } from './ArtifactReferenceScope';
import { queueThumbnail } from './thumbnail-queue';
import { staysBelow } from './artifact-paths';
import { clampPan, computeFitScale, scaleBounds, stepZoomScale, wheelDeltaPx, wheelZoomFactor, zoomAtPoint, type Point, type Size } from './image-viewer-math';
import { t } from '../shared/i18n';

/** A file's extension as a short label (`PNG`), or nothing. */
export function extensionLabel(name: string) {
  return /\.([a-z0-9]{1,5})$/i.exec(name)?.[1].toUpperCase() ?? '';
}

/** A workspace image by path (`explicit`: an attached file, read only when the user opens it), or a
 * transcript attachment by id (with `path` when it was attached by path: opened and saved from there). */
/** `document`: the Markdown file (as previewed) that shows this image, relative to it (see previewInlineImage). */
export type Source = { path: string; explicit?: boolean; document?: string } | { id: string; sessionId: string; path?: string };
type ImageAction = 'copy' | 'download';
/** `inline`: the chat's own thumbnail; `card`: an attachment card above a user message; `chip`: a file named inside its text. */
export type ImageVariant = 'inline' | 'card' | 'chip';

export function AttachmentImage({ attachment, onOpen }: { attachment: MessageAttachment; onOpen: (attachment: MessageAttachment) => void }) {
  const scope = useArtifactScope();
  if (!scope?.sessionId) return attachment.path ? <WorkspaceImage name={attachment.name} path={attachment.path} explicit onOpen={() => onOpen(attachment)} />
    : <span>{attachment.name}</span>;
  // An image attached by path is thumbnailed on its machine like the activity card's, inside the folder or not.
  return <ImageView key={JSON.stringify([scope.workspaceId, scope.sessionId, attachment.id, attachment.revision, attachment.path])}
    workspaceId={scope.workspaceId} source={{ id: attachment.id, sessionId: scope.sessionId, path: attachment.path }} name={attachment.name}
    title={attachment.path} onOpen={() => onOpen(attachment)} />;
}

/** The size an `<img>` asks for (its `width`, `height`): pixels, or a percentage of the space it is in. */
export type ImageSize = { width?: string; height?: string };

export function WorkspaceImage({ name, path, fallback, onOpen, size }: {
  name: string; path: string; explicit?: boolean; fallback?: string; onOpen: (path: string) => void; size?: ImageSize;
}) {
  const scope = useArtifactScope();
  const { match, ref } = useArtifactResolution(path);
  // A Markdown file's own image, written relative to it in its directory or below: shown like the file's other content, even
  // when the file is outside the folder (its preview was opened on request).
  const own = scope?.file !== undefined && staysBelow(path) ? match === 'outside' ? ref : match && typeof match === 'object' ? match.path : undefined : undefined;
  if (scope && own) return <ImageView key={JSON.stringify([scope.workspaceId, scope.file, own])} workspaceId={scope.workspaceId}
    source={{ path: own, document: own.startsWith('/') ? scope.file : undefined }} name={name} size={size} onOpen={() => onOpen(own)} />;
  // Outside the folder (an absolute path): opened on request, never thumbnailed in the background.
  const outside = match === 'outside' ? ref : match && typeof match === 'object' && match.path.startsWith('/') ? match.path : undefined;
  if (outside) return <button type="button" className="artifact-link" title={t('files.open', { name: outside })} data-file-path={outside} onClick={() => onOpen(outside)}>{t('files.view', { name })}</button>;
  if (!scope || !match || typeof match !== 'object') return <span>{fallback || name}</span>;
  return <ImageView key={JSON.stringify([scope.workspaceId, scope.sessionId, match.path])} workspaceId={scope.workspaceId}
    source={{ path: match.path }} name={name} size={size} onOpen={() => onOpen(match.path)} />;
}

const cssSize = (value?: string) => value === undefined ? undefined : /%$/.test(value) ? value : `${value}px`;
function sized(size?: ImageSize): { 'data-sized'?: string; style?: CSSProperties } {
  if (!size?.width && !size?.height) return {};
  return { 'data-sized': size.width ? 'width' : 'height', style: { width: cssSize(size.width), height: size.width ? undefined : cssSize(size.height) } };
}

async function copyPixels(image: HTMLImageElement) {
  const { naturalWidth: width, naturalHeight: height } = image;
  if (!width || !height) throw new Error(t('files.imageNotLoaded'));
  if (width * height > 64 * 1024 * 1024) throw new Error(t('files.imageTooLarge'));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const context = canvas.getContext('2d');
    if (!context) throw new Error(t('files.cannotReadPixels'));
    context.drawImage(image, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error(t('files.cannotMakeClipboard'))), 'image/png'));
    await window.desktop.copyImage(new Uint8Array(await blob.arrayBuffer()));
  } finally { canvas.width = canvas.height = 0; }
}

function imageUrl(preview: ArtifactPreview): { url: string; revoke: boolean } {
  if (preview.kind !== 'image') throw new Error(preview.notice || t('files.notImage'));
  if (preview.previewUrl) return { url: preview.previewUrl, revoke: false };
  if (!preview.data) throw new Error(preview.notice || t('files.notImage'));
  return { url: URL.createObjectURL(new Blob([new Uint8Array(preview.data)], { type: preview.mime })), revoke: true };
}

/** An error as the user should read it, without Electron's "Error invoking remote method" wrapper. */
const readable = (error: unknown) => (error instanceof Error ? error.message : String(error))
  .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');

/** Copies the image shown (or, with none, the original read now) to the clipboard. */
async function copyImage(shown: HTMLImageElement | null, readOriginal: () => Promise<ArtifactPreview>) {
  const image = shown ?? new Image();
  const temporary = shown ? undefined : imageUrl(await readOriginal());
  try {
    if (temporary) image.src = temporary.url;
    await image.decode();
    await copyPixels(image);
  } finally { if (temporary?.revoke) URL.revokeObjectURL(temporary.url); }
}

/**
 * Unified image lightbox modal: fitted by default, supports Ctrl/Cmd+wheel (and pinch) zoom
 * anchored at the pointer, mouse drag panning, double-click zoom toggle, 1:1 / fit HUD, copy, and download.
 */
type ZoomMode = 'fit' | 'actual' | 'custom';

export function ImagePreviewDialog({ name, thumbnail, readOriginal, download, saveAs, onViewFile, onClose }: {
  name: string; thumbnail?: string; readOriginal: () => Promise<ArtifactPreview>;
  download?: () => Promise<unknown>; saveAs?: () => Promise<unknown>;
  onViewFile?: () => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const fullImage = useRef<HTMLImageElement>(null);
  const [original, setOriginal] = useState('');
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [natural, setNatural] = useState<Size | null>(null);
  const [viewport, setViewport] = useState<Size>({ width: 0, height: 0 });
  const [mode, setMode] = useState<ZoomMode>('fit');
  const [customScale, setCustomScale] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ pointerId: number; startX: number; startY: number; originPan: Point; moved: boolean } | null>(null);

  useLayoutEffect(() => { if (dialog.current && !dialog.current.open) dialog.current.showModal(); }, []);
  useEffect(() => {
    let retired = false;
    let opened: { url: string; revoke: boolean } | undefined;
    setNatural(null);
    setMode('fit');
    setPan({ x: 0, y: 0 });
    void readOriginal().then(preview => {
      if (retired) return;
      opened = imageUrl(preview);
      setOriginal(opened.url);
    }).catch(error => { if (!retired) setLoadError(readable(error)); });
    return () => { retired = true; if (opened?.revoke) URL.revokeObjectURL(opened.url); };
  }, [readOriginal]);

  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const measure = () => setViewport({ width: el.clientWidth, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const img = fullImage.current;
    if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNatural({ width: img.naturalWidth, height: img.naturalHeight });
    }
  }, [original]);

  const fitScale = natural && viewport.width > 0 && viewport.height > 0 ? computeFitScale(natural, viewport) : 1;
  const scale = mode === 'fit' ? fitScale : mode === 'actual' ? 1 : customScale;
  const actualSize = mode === 'actual';
  const bounds = scaleBounds(fitScale);
  const stateRef = useRef({ natural, viewport, fitScale, scale, pan, mode });
  stateRef.current = { natural, viewport, fitScale, scale, pan, mode };

  const resetToFit = useCallback(() => { setMode('fit'); setPan({ x: 0, y: 0 }); }, []);
  const setActual = useCallback(() => { setMode('actual'); setPan({ x: 0, y: 0 }); }, []);
  const stepZoom = useCallback((direction: 1 | -1) => {
    const s = stateRef.current;
    if (!s.natural || s.viewport.width <= 0) return;
    const next = zoomAtPoint({ scale: s.scale, pan: s.pan }, stepZoomScale(s.scale, direction, s.fitScale), { x: 0, y: 0 }, s.natural, s.viewport, s.fitScale);
    setMode('custom');
    setCustomScale(next.scale);
    setPan(next.pan);
  }, []);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      const s = stateRef.current, box = canvas.current?.getBoundingClientRect();
      if (!s.natural || !box || box.width <= 0 || box.height <= 0) return;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        event.stopPropagation();
        const anchor = { x: event.clientX - (box.left + box.width / 2), y: event.clientY - (box.top + box.height / 2) };
        const dy = wheelDeltaPx(event.deltaY, event.deltaMode, box.height);
        const next = zoomAtPoint({ scale: s.scale, pan: s.pan }, s.scale * wheelZoomFactor(dy), anchor, s.natural, s.viewport, s.fitScale);
        setMode('custom');
        setCustomScale(next.scale);
        setPan(next.pan);
      } else if (s.natural.width * s.scale > s.viewport.width + 1 || s.natural.height * s.scale > s.viewport.height + 1) {
        event.preventDefault();
        const dx = wheelDeltaPx(event.deltaX, event.deltaMode, box.width);
        const dy = wheelDeltaPx(event.deltaY, event.deltaMode, box.height);
        setPan(clampPan({ x: s.pan.x - dx, y: s.pan.y - dy }, s.natural, s.viewport, s.scale));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !natural) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, originPan: pan, moved: false };
    setDragging(true);
  }
  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId || !natural) return;
    const dx = event.clientX - current.startX, dy = event.clientY - current.startY;
    if (!current.moved && Math.hypot(dx, dy) > 3) current.moved = true;
    setPan(clampPan({ x: current.originPan.x + dx, y: current.originPan.y + dy }, natural, viewport, scale));
  }
  function endDrag(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    drag.current = null;
    setDragging(false);
  }
  function onDoubleClick(event: MouseEvent<HTMLDivElement>) {
    const box = canvas.current?.getBoundingClientRect();
    if (!natural || !box) return;
    if (mode !== 'fit') { resetToFit(); return; }
    const targetScale = fitScale < 0.95 ? 1 : Math.max(2, fitScale * 2);
    const anchor = { x: event.clientX - (box.left + box.width / 2), y: event.clientY - (box.top + box.height / 2) };
    const next = zoomAtPoint({ scale, pan }, targetScale, anchor, natural, viewport, fitScale);
    setMode(targetScale === 1 ? 'actual' : 'custom');
    setCustomScale(next.scale);
    setPan(next.pan);
  }
  function onKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (!original || loadError) return;
    if (event.key === '+' || event.key === '=') { event.preventDefault(); stepZoom(1); }
    else if (event.key === '-' || event.key === '_') { event.preventDefault(); stepZoom(-1); }
    else if (event.key === '0') { event.preventDefault(); resetToFit(); }
    else if (event.key === '1') { event.preventDefault(); setActual(); }
  }

  async function act(action: ImageAction | 'saveAs') {
    setActionError('');
    try {
      if (action === 'download') await download?.();
      else if (action === 'saveAs') await saveAs?.();
      else await copyImage(fullImage.current, readOriginal);
    } catch (error) { setActionError(readable(error)); }
  }
  function contextMenu(event: MouseEvent) {
    showContextMenu(event, [
      { label: t('files.copyImage'), icon: <Copy size={14} />, onSelect: () => act('copy') },
      !!download && { label: t('files.downloadImage'), icon: <Download size={14} />, onSelect: () => act('download') },
      !!saveAs && { label: t('files.saveAs'), icon: <Download size={14} />, onSelect: () => act('saveAs') },
    ], t('files.imageActions'));
  }
  // An information dialog: a click outside closes it (closedby), and the focus starts on the dialog, not its close button.
  return createPortal(<dialog className="chat-image-dialog" ref={dialog} aria-label={t('files.imagePreview', { name })} closedby="any" tabIndex={-1}
    onKeyDown={onKeyDown}
    onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}
    onClose={onClose}>
    <div className="chat-image-dialog-bar">
      <span className="chat-image-dialog-name">{name}</span>
      {original && !loadError && <small className="chat-image-dialog-hint">{t('files.imageViewerHint')}</small>}
      <button type="button" className="icon-button" title={t('files.copyImage')} disabled={!original || !!loadError} onClick={() => void act('copy')}><Copy size={17} /></button>
      {download && <button type="button" className="icon-button" title={t('files.downloadImage')} onClick={() => void act('download')}><Download size={17} /></button>}
      <button type="button" className="icon-button" aria-label={t('files.closeImage')} onClick={() => dialog.current?.close()}><X size={19} /></button>
    </div>
    <div className="chat-image-canvas" ref={canvas} data-actual-size={actualSize} data-zoom={Math.round(scale * 100)}
      data-pan={`${Math.round(pan.x)},${Math.round(pan.y)}`}>
      {loadError ? <span className="chat-image-status chat-image-failed" role="alert"><ImageOff size={40} aria-hidden="true" />
        <span>{loadError}{onViewFile && <> <button type="button" className="artifact-link" onClick={() => { dialog.current?.close(); onViewFile(); }}>{t('files.viewFile')}</button></>}</span></span>
        : original ? <>
          <div className="chat-image-stage" data-ready={natural ? 'true' : undefined} data-dragging={dragging ? 'true' : undefined}
            onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}
            onDoubleClick={onDoubleClick} onContextMenu={contextMenu}>
            <img ref={fullImage} className="chat-image-media" src={original} alt={name} draggable={false}
              style={natural ? { width: `${natural.width}px`, height: `${natural.height}px`,
                transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${scale})` } : undefined}
              onLoad={event => {
                const img = event.currentTarget;
                if (img.naturalWidth > 0 && img.naturalHeight > 0) setNatural({ width: img.naturalWidth, height: img.naturalHeight });
              }}
              onError={() => setLoadError(t('files.decodeFailed'))} />
          </div>
          <div className="chat-image-hud" role="toolbar" aria-label={t('files.imageActions')}
            onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
            <button type="button" className="icon-button" aria-label={t('files.zoomOut')} title={t('files.zoomOut')}
              disabled={!natural || scale <= bounds.min + 1e-4} onClick={() => stepZoom(-1)}><Minus size={15} /></button>
            <button type="button" className="chat-image-zoom-readout" aria-label={t('files.resetZoom')} title={t('files.resetZoom')}
              disabled={!natural} onClick={resetToFit}>{Math.round(scale * 100)}%</button>
            <button type="button" className="icon-button" aria-label={t('files.zoomIn')} title={t('files.zoomIn')}
              disabled={!natural || scale >= bounds.max - 1e-4} onClick={() => stepZoom(1)}><Plus size={15} /></button>
            <span className="chat-image-hud-sep" aria-hidden="true" />
            <button type="button" className="chat-image-size-toggle" aria-label={t(actualSize ? 'files.fitWindow' : 'files.actualSize')}
              title={t(actualSize ? 'files.fitWindow' : 'files.actualSize')} disabled={!natural}
              onClick={actualSize ? resetToFit : setActual}>
              {actualSize ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}
              <span>{actualSize ? t('files.fitWindow') : '1:1'}</span>
            </button>
          </div>
        </> : <span role="status" className="chat-image-status chat-image-loading">
          {thumbnail && <img src={thumbnail} alt="" draggable={false} />}{t('files.loadingOriginal')}
        </span>}
    </div>
    {actionError && <span role="alert" className="chat-image-error">{actionError}</span>}
  </dialog>, document.body);
}

export function ImageView({ workspaceId, source, name, onOpen, variant = 'inline', title, preview, mention, size }: {
  workspaceId: string; source: Source; name: string; onOpen: () => void;
  variant?: ImageVariant; title?: string;
  /** An inline image's own size (an `<img>` with `width` or `height`), else the chat's. */
  size?: ImageSize;
  /** A thumbnail the caller already has (and owns), shown until this view reads its own. */
  preview?: string;
  /** A chip's text: the @-mention it stands for, copied with the text around it (the name is drawn, not text). */
  mention?: string;
}) {
  const frame = useRef<HTMLSpanElement>(null);
  const [thumbnail, setThumbnail] = useState('');
  const [actionError, setActionError] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [previewFailed, setPreviewFailed] = useState(false);
  const path = source.path;
  const id = 'id' in source ? source.id : undefined;
  const sessionId = 'id' in source ? source.sessionId : undefined;
  // Attached files may sit outside the folder: their originals are read like a file the user opens.
  const explicit = 'id' in source ? path !== undefined : !!source.explicit;
  const document = 'id' in source ? undefined : source.document;
  const readOriginal = useCallback(() => path !== undefined && explicit ? window.desktop.previewArtifact(workspaceId, path)
    : path !== undefined && id === undefined ? window.desktop.previewInlineImage(workspaceId, path, document)
    : window.desktop.previewMessageAttachment(workspaceId, sessionId!, id!), [workspaceId, path, sessionId, id, explicit, document]);
  const download = useCallback((mode: 'open' | 'saveAs' = 'open') => path === undefined && id !== undefined
    ? window.desktop.downloadMessageAttachment(workspaceId, sessionId!, id, { mode })
    : window.desktop.downloadArtifact(workspaceId, path!, { mode }), [workspaceId, path, sessionId, id]);
  const saveAs = useCallback(() => download('saveAs'), [download]);

  useEffect(() => {
    let retired = false, opened: { url: string; revoke: boolean } | undefined, cancel: (() => void) | undefined;
    const observer = new IntersectionObserver(entries => {
      if (retired) return;
      if (!entries.at(-1)?.isIntersecting) { cancel?.(); cancel = undefined; return; }
      cancel ??= queueThumbnail(async () => {
        observer.disconnect();
        try {
          const result = id === undefined ? await window.desktop.previewInlineImageThumbnail(workspaceId, path!, document)
            : await window.desktop.previewMessageAttachmentThumbnail(workspaceId, sessionId!, id);
          if (retired || result.kind !== 'image' || (!result.data && !result.previewUrl)) return;
          opened = imageUrl(result);
          setThumbnail(opened.url);
        } catch { /* 单张图片失败不影响文字或后续缩略图。 */ }
      });
    }, { root: frame.current?.closest('.conversation-scroll, .artifact-content') });
    observer.observe(frame.current!);
    return () => { retired = true; cancel?.(); observer.disconnect(); if (opened?.revoke) URL.revokeObjectURL(opened.url); };
  }, [workspaceId, path, sessionId, id, document]);

  function contextMenu(event: MouseEvent) {
    showContextMenu(event, [
      { label: t('files.copyImage'), icon: <Copy size={14} />, onSelect: () => act('copy') },
      { label: t('files.downloadImage'), icon: <Download size={14} />, onSelect: () => act('download') },
      { label: t('files.saveAs'), icon: <Download size={14} />, onSelect: () => act('saveAs') },
      !expanded && { label: t('files.zoom'), icon: <ImageIcon size={14} />, onSelect: () => { setActionError(''); setExpanded(true); } },
    ], t('files.imageActions'));
  }
  async function act(action: ImageAction | 'saveAs') {
    setActionError('');
    try {
      if (action === 'download') await download('open');
      else if (action === 'saveAs') await saveAs();
      else await copyImage(null, readOriginal);
    } catch (error) { setActionError(error instanceof Error ? error.message : String(error)); }
  }
  const errorNotice = actionError && <span role="alert" className="chat-image-error">{actionError}</span>;
  const shown = thumbnail || (!previewFailed && preview) || '';
  // In a chip the picture is only its icon (the button names the file), and an alt text would be copied with the text.
  const image = shown && <img alt={variant === 'chip' ? '' : name} src={shown} draggable={false} onError={() => thumbnail ? setThumbnail('') : setPreviewFailed(true)} />;
  const zoom = { 'aria-label': t('files.zoomName', { name }), title: title ?? name, onContextMenu: contextMenu,
    onClick: () => { setActionError(''); setExpanded(true); } };
  const frameProps = variant === 'card' ? { className: 'attachment-card attachment-card-image', 'data-attachment-card': 'image', 'data-thumbnail': shown ? 'image' : 'icon' }
    : variant === 'chip' ? { className: 'attachment-chip-frame', 'data-attachment-chip': name, 'data-thumbnail': shown ? 'image' : 'icon', 'data-mention': mention }
    : { className: 'chat-image', 'data-chat-image': name, ...sized(size) };
  return <span ref={frame} {...frameProps}>
    {variant === 'card' ? <button type="button" className="attachment-card-open" {...zoom}>
      {image || <span className="attachment-card-placeholder"><ImageIcon size={20} aria-hidden="true" /><span>{extensionLabel(name)}</span></span>}
    </button> : variant === 'chip' ? <button type="button" className="attachment-chip" {...zoom}>
      <span className="attachment-chip-icon">{image || <ImageIcon size={13} aria-hidden="true" />}</span>
      {mention === undefined ? <span className="attachment-chip-name">{name}</span>
        : <><span className="attachment-chip-name" data-label={name} /><span className="attachment-chip-source">{mention}</span></>}
    </button> : <button type="button" className="chat-image-open" {...zoom}>
      {image || <ImageIcon size={19} aria-hidden="true" />}
    </button>}
    {!expanded && errorNotice}
    {expanded && <ImagePreviewDialog name={name} thumbnail={shown} readOriginal={readOriginal} download={() => download('open')} saveAs={saveAs}
      onViewFile={onOpen} onClose={() => setExpanded(false)} />}
  </span>;
}
