import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, Code, Copy, Download, ExternalLink, File, FileCode, FileImage, FileJson, FileQuestion, FileText, Loader2, Maximize2, Paperclip, RefreshCw, TextSelect, WrapText, X } from 'lucide-react';
import { fileKind, type FileKind } from './file-kind';
import { copyWithToast, showContextMenu, type MenuEntry } from './ContextMenu';
import { pointedContent, selectionWithin } from './message-menus';
import type { ArtifactPreview, MessageAttachment, Workspace } from '../shared/types';
import type { DownloadMode } from '../shared/downloads';
import { ArtifactMarkdown } from './ArtifactLinks';
import { ImagePreviewDialog } from './ChatImage';
import { CodePreview } from './CodePreview';
import { parseDelimitedSheet } from './csv-parse';
import { OfficePreview, SheetPreview } from './OfficePreview';
import { useDesktopState } from './desktop-state';
import { isRelativePath, parentPath, pathBasename, type LineRange, type OpenPath } from './artifact-paths';
import { ArtifactReferenceScope } from './ArtifactReferenceScope';
import { FileTree, type TreeOpen } from './FileTree';
import { useSideFeed } from './side-feed';
import { VsCodeIcon } from './VsCodeIcon';
import { t } from '../shared/i18n';
import { LARGE_TEXT_BYTES, TEXT_OPEN_BYTES } from '../shared/preview-limits';
import './artifacts.css';

const fileIcons: Record<FileKind, typeof File> = { script: FileCode, data: FileJson, doc: FileText, style: FileCode, media: FileImage, other: File };
const FileIcon = ({ 'data-kind': kind, ...props }: { className?: string; 'data-kind': FileKind; 'aria-hidden': 'true' }) => {
  const Icon = fileIcons[kind];
  return <Icon data-kind={kind} {...props} />;
};

export type FileTarget = { path: string; lines?: LineRange } | { attachment: MessageAttachment };
function errorText(error: unknown) {
  return String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}
function sizeLabel(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}
const kinds = { directory: 'files.kindDirectory', markdown: 'files.kindMarkdown', html: 'files.kindHtml', code: 'files.kindCode', text: 'files.kindText', document: 'files.kindDocument',
  image: 'files.kindImage', pdf: 'files.kindPdf', video: 'files.kindVideo', audio: 'files.kindAudio', binary: 'files.kindBinary' } as const;

function MediaPreview({ preview, onExpand }: { preview: ArtifactPreview; onExpand?: () => void }) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  const playable = preview.kind === 'video' || preview.kind === 'audio';
  useEffect(() => {
    setFailed(false);
    // Streamed large files use a privileged lectern-media:// URL directly without IPC buffer copies.
    if (preview.previewUrl) {
      setUrl(preview.previewUrl);
      return;
    }
    if (!preview.data) { setUrl(''); return; }
    // Use blob URLs for images, PDFs, audio, and video alike to avoid freezing on giant base64 strings.
    const blob = new Blob([new Uint8Array(preview.data)], { type: preview.kind === 'pdf' ? 'application/pdf' : preview.mime });
    const value = URL.createObjectURL(blob);
    setUrl(value);
    return () => URL.revokeObjectURL(value);
  }, [preview, playable]);
  if (failed) return <p className="artifact-note">{playable ? t('files.cannotPlay', { kind: t(kinds[preview.kind]) }) : t('files.cannotDecode')}</p>;
  if (!url) return <div className="artifact-loading" role="status"><Loader2 size={17} className="rotating" />{t('files.loading')}</div>;
  if (preview.kind === 'pdf') return <iframe className="artifact-pdf" title={t('files.pdfPreview', { name: preview.name })} src={url + '#toolbar=1&navpanes=0&view=FitH'} />;
  if (preview.kind === 'video') return <div className="artifact-video">
    <video src={url} controls preload="metadata" aria-label={t('files.videoLabel', { name: preview.name })} onError={() => setFailed(true)} />
  </div>;
  if (preview.kind === 'audio') return <div className="artifact-audio">
    <audio src={url} controls preload="metadata" aria-label={t('files.audioLabel', { name: preview.name })} onError={() => setFailed(true)} />
  </div>;
  return <div className="artifact-image">
    <button type="button" className="artifact-image-open" aria-label={t('files.zoomName', { name: preview.name })}
      title={t('files.zoom')} onClick={onExpand}>
      <img src={url} alt={preview.name} decoding="async" draggable={false} onError={() => setFailed(true)} />
    </button>
  </div>;
}


interface Props {
  workspace: Workspace;
  /** The conversation an attachment belongs to (it is read through it). */
  sessionId?: string;
  target: FileTarget;
  /** The conversation's name for an attachment's path row; clicking it shows that conversation. */
  owner?: { name: string; show(): void };
  /** A link in the file, a folder's entry: opened in the panel, `from` this tab. */
  onOpen(path: string, lines: LineRange | undefined, how: TreeOpen): void;
  onClose(): void;
  /** The root's classes: in the side panel, its slot (with the file preview's class that tests and styles know). */
  className?: string;
}

/**
 * A file's or an attachment's tab (UI v3, T03 and V04): one path row (where it is, its kind and size, its tools), then
 * the content as the preview always showed it: code with line numbers, Markdown rendered or as source, text, images,
 * PDF, audio and video. A folder shows as a tree of its own. Read once; again on 重新读取.
 */
export function FileView({ workspace, sessionId, target, owner, onOpen, onClose, className = 'side-slot artifact-drawer' }: Props) {
  const [preview, setPreview] = useState<ArtifactPreview>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [chosenSource, setSource] = useState<boolean>();
  const [imageExpanded, setImageExpanded] = useState(false);
  const { demo, vscode } = useSideFeed();
  const prefs = useDesktopState();
  const [chosenWrap, setWrap] = useState<boolean>();
  const wrap = chosenWrap ?? prefs.previewWrap;
  /** The user chose to open a file too large to open at once. */
  const [whole, setWhole] = useState(false);
  const lines = 'path' in target ? target.lines : undefined;
  const maxRenderedMarkdownBytes = 2 * 1024 * 1024;
  const canRenderHtml = preview?.kind === 'html' && !preview.large && preview.size > 0
    && (!!preview.previewUrl || (preview.text !== undefined && !preview.truncated));
  const canRenderMarkdown = preview?.kind === 'markdown' && preview.text !== undefined && !preview.large
    && preview.size <= maxRenderedMarkdownBytes;
  const canRenderOffice = preview?.kind === 'document' && !!preview.office;
  const delimitedExt = preview?.kind === 'text' && preview.text !== undefined && !preview.large && !preview.truncated
    ? /\.(csv|tsv)$/i.exec(preview.name)?.[1]?.toLowerCase() : undefined;
  const canRenderCsv = !!delimitedExt;
  const csvSheets = useMemo(
    () => (canRenderCsv && preview?.text !== undefined
      ? [parseDelimitedSheet(preview.text, preview.name, delimitedExt === 'tsv' ? '\t' : ',')]
      : undefined),
    [canRenderCsv, preview?.text, preview?.name, delimitedExt],
  );
  // Cited lines are lines of the source; HTML/Office default to rendered preview, while large Markdown/CSV stay source unless asked.
  const defaultSource = preview?.kind === 'html'
    ? !!lines || !canRenderHtml
    : canRenderOffice
      ? false
      : preview?.kind === 'markdown' && !canRenderMarkdown
        ? true
        : !!lines || (preview?.size ?? 0) > TEXT_OPEN_BYTES;
  const source = chosenSource ?? defaultSource;
  const request = useRef<{ attempt: number; identity: string; whole: boolean; value: Promise<ArtifactPreview> }>(null);
  const identity = 'path' in target ? target.path : target.attachment.id;
  useEffect(() => {
    let active = true;
    // React StrictMode replays effects. Reuse this read, including its native access prompt.
    if (!request.current || request.current.attempt !== attempt || request.current.identity !== identity || request.current.whole !== whole) request.current = {
      attempt, identity, whole, value: 'path' in target ? window.desktop.previewArtifact(workspace.id, target.path, whole)
        : window.desktop.previewMessageAttachment(workspace.id, sessionId ?? '', target.attachment.id),
    };
    request.current.value.then(value => { if (active) setPreview(value); }, error => { if (active) setError(errorText(error)); });
    return () => { active = false; };
  }, [workspace.id, sessionId, identity, attempt, whole]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setImageExpanded(false); setSource(undefined); setWhole(false); }, [identity]);
  const reload = () => { setPreview(undefined); setError(''); setAttempt(value => value + 1); };
  const canExpandImage = preview?.kind === 'image' && (!!preview.data || !!preview.previewUrl);
  const isLocalFile = workspace.kind === 'local' && 'path' in target;
  const readCurrentImage = useCallback(() => Promise.resolve(preview!), [preview]);
  const downloadOriginal = useCallback((mode: DownloadMode = 'open') => 'path' in target
    ? window.desktop.downloadArtifact(workspace.id, preview?.path ?? target.path, { mode })
    : window.desktop.downloadMessageAttachment(workspace.id, sessionId ?? '', target.attachment.id, { mode }),
    [workspace.id, sessionId, preview?.path, target]);
  const saveOriginalAs = useCallback(() => downloadOriginal('saveAs'), [downloadOriginal]);
  const path = preview?.path ?? ('path' in target ? target.path : target.attachment.name);
  const title = path === '.' ? workspace.name : preview?.name || pathBasename(path);
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const open = useCallback<OpenPath>((next, nextLines) => onOpenRef.current(next, nextLines, {}), []);
  async function download(mode: DownloadMode = 'open') {
    setSaving(true);
    setSaveError('');
    try {
      const complete = await downloadOriginal(mode);
      if (complete) setSaved(true);
    } catch (error) { setSaveError(errorText(error)); }
    finally { setSaving(false); }
  }
  async function openExternal() {
    if (!isLocalFile || !preview) return;
    setSaveError('');
    try {
      await window.desktop.openArtifactExternal(workspace.id, preview.path ?? target.path);
    } catch (error) { setSaveError(errorText(error)); }
  }
  const canOpenInVsCode = vscode && 'path' in target && !!preview;
  async function openInVsCode() {
    if (!('path' in target) || !preview) return;
    setSaveError('');
    try {
      await window.desktop.openArtifactInVsCode(workspace.id, preview.path ?? target.path, {
        kind: preview.kind === 'directory' ? 'directory' : 'file',
        line: lines?.start,
      });
    } catch (error) { setSaveError(errorText(error)); }
  }
  function menu(event: React.MouseEvent<HTMLElement>) {
    const selected = selectionWithin(event.currentTarget).trim(), linked = pointedContent(event.target).file;
    const filePath = 'path' in target ? (path === '.' ? workspace.cwd : path) : undefined;
    const text = preview?.text !== undefined && preview.kind !== 'directory' ? preview.text : undefined;
    const parent = 'path' in target ? parentPath(path) : undefined;
    const entries: (MenuEntry | false)[] = [
      !!selected && { label: t('files.copySelection'), icon: <TextSelect size={14} />, onSelect: () => copyWithToast(selected) },
      !!linked && { label: t('files.previewLinked'), icon: <FileText size={14} />, onSelect: () => open(linked) },
      !!linked && { label: t('files.copyLinkedPath'), icon: <Copy size={14} />, onSelect: () => copyWithToast(linked) },
      'separator',
      !!text && { label: t('files.copyContent'), icon: <Copy size={14} />, onSelect: () => copyWithToast(text, t(preview?.truncated ? 'files.copiedPartial' : 'files.copied')) },
      !!filePath && { label: t('files.copyPath'), icon: <Copy size={14} />, onSelect: () => copyWithToast(filePath) },
      { label: t('files.copyName'), icon: <Copy size={14} />, onSelect: () => copyWithToast(title) },
      canExpandImage && { label: t('files.zoom'), icon: <Maximize2 size={14} />, onSelect: () => setImageExpanded(true) },
      canOpenInVsCode && { label: t('files.openInVsCode'), icon: <VsCodeIcon size={14} />, disabled: demo, onSelect: () => void openInVsCode() },
      isLocalFile && !!preview && preview.kind !== 'directory' && { label: t('files.openWithDefaultApp'), icon: <ExternalLink size={14} />, disabled: demo, onSelect: () => void openExternal() },
      !!preview && preview.kind !== 'directory' && { label: t('files.downloadAndOpen'), icon: <Download size={14} />, onSelect: () => void download('open') },
      !!preview && preview.kind !== 'directory' && { label: t('files.saveAs'), icon: <Download size={14} />, onSelect: () => void download('saveAs') },
      'separator',
      canSwitchView && { label: t(switchViewLabel), icon: <Code size={14} />, onSelect: () => setSource(!source) },
      !!parent && { label: t('files.openParent'), icon: <FileText size={14} />, onSelect: () => open(parent) },
      { label: t('files.reload'), icon: <RefreshCw size={14} />, onSelect: reload },
      { label: t('files.closeTab'), icon: <X size={14} />, onSelect: onClose },
    ];
    showContextMenu(event, entries, t('files.filePreview'));
  }
  // The path row: a file's folder, then its directories, then its name; an attachment's conversation first.
  const parts = 'path' in target && path !== '.' ? path.replace(/^\.\//, '').split('/').filter(Boolean) : [];
  const showingHtml = canRenderHtml && !source;
  const showingOffice = canRenderOffice && !source;
  const showingCsv = canRenderCsv && !source && !!csvSheets;
  const canSwitchView = canRenderMarkdown
    || (canRenderHtml && preview?.text !== undefined)
    || (canRenderOffice && preview?.text !== undefined)
    || canRenderCsv;
  const switchViewLabel = canRenderOffice
    ? (source ? 'files.officeShowPreview' : 'files.officeShowText')
    : canRenderCsv
      ? (source ? 'files.csvShowTable' : 'files.showSource')
      : (source ? 'files.showRendered' : 'files.showSource');
  const textual = preview?.text !== undefined && preview.kind !== 'directory' && !preview.large
    && !(canRenderMarkdown && !source) && !showingHtml && !showingOffice && !showingCsv;
  let crumbs: ReactNode;
  if ('attachment' in target) crumbs = <>{owner && <button type="button" onClick={owner.show}>{owner.name}</button>}<span>{t('files.sessionAttachment')}</span>
    <span><Paperclip aria-hidden="true" /><span>{title}</span></span></>;
  else crumbs = <>{isRelativePath(path) ? <span title={workspace.cwd}>{workspace.name}</span> : null}
    {parts.slice(0, -1).map((part, index) => <span key={index}>{part}</span>)}
    {path !== '.' && <span title={path}><FileIcon className="side-tab-icon" data-kind={fileKind(path)} aria-hidden="true" /><span>{parts.at(-1) ?? title}</span></span>}</>;
  return <div className={className} data-artifact-path={path} data-artifact-kind={preview?.kind} onContextMenu={menu}>
    <div className="side-crumbs">
      <div className="side-path">{crumbs}</div>
      {preview && <span className="side-facts" title={t(kinds[preview.kind])}>{preview.kind === 'directory' ? t(kinds.directory) : sizeLabel(preview.size)}</span>}
      <span className="side-tools">
        {textual && <button type="button" className="side-tool" aria-pressed={wrap} aria-label={t('files.wrap')} title={t('files.wrap')} onClick={() => setWrap(!wrap)}><WrapText /></button>}
        {showingHtml && <button type="button" className="side-tool" aria-label={t('files.reload')} title={t('files.reload')} onClick={reload}><RefreshCw /></button>}
        {canSwitchView && <button type="button" className="side-tool" aria-pressed={source} data-view-switch
          aria-label={t(switchViewLabel)} title={t(switchViewLabel)} onClick={() => setSource(!source)}><Code /></button>}
        {canExpandImage && <button type="button" className="side-tool" aria-label={t('files.zoom')} title={t('files.zoom')}
          onClick={() => setImageExpanded(true)}><Maximize2 /></button>}
        {canOpenInVsCode && <button type="button" className="side-tool" disabled={demo} aria-label={t('files.openInVsCode')}
          title={t(workspace.kind === 'ssh' ? 'files.openInVsCodeSshHint' : 'files.openInVsCode')} onClick={() => void openInVsCode()}><VsCodeIcon /></button>}
        {isLocalFile && preview && preview.kind !== 'directory' && <button type="button" className="side-tool" disabled={demo}
          aria-label={t('files.openWithDefaultApp')} title={t('files.openWithDefaultApp')} onClick={() => void openExternal()}><ExternalLink /></button>}
        {preview && preview.kind !== 'directory' && <button type="button" className="side-tool" disabled={saving} aria-label={t('files.downloadAndOpen')}
          title={t(saving ? 'files.saving' : saved ? 'files.saved' : 'files.downloadAndOpen')} onClick={() => void download('open')}>{saved ? <Check /> : <Download />}</button>}
      </span>
    </div>
    {saveError && <p role="alert" className="artifact-error">{saveError}</p>}
    <div className={'artifact-content' + (preview?.kind === 'pdf' ? ' artifact-content-pdf' : showingHtml ? ' artifact-content-html' : (showingOffice || showingCsv) ? ' artifact-content-office' : '')}>
      {error ? <div className="artifact-unavailable" role="alert"><FileQuestion size={27} /><strong>{t('files.cannotOpen')}</strong><p>{error}</p>
        <button className="secondary-button" onClick={() => { setError(''); setAttempt(value => value + 1); }}><RefreshCw size={13} />{t('files.retry')}</button>
      </div> : !preview ? <div className="artifact-loading" role="status"><Loader2 size={17} className="rotating" />{t('files.reading')}</div> : <>
        {preview.notice && !showingOffice && !preview.large && <p className="artifact-note">{preview.notice}</p>}
        {preview.large ? <div className="artifact-unavailable artifact-large" role="group" aria-label={t('files.largeTitle', { size: sizeLabel(preview.size) })}>
          {preview.kind === 'image' || preview.kind === 'video' || preview.kind === 'audio' ? <FileImage size={27} /> : <FileText size={27} />}
          <strong>{t('files.largeTitle', { size: sizeLabel(preview.size) })}</strong>
          <p>{preview.kind === 'image' || preview.kind === 'pdf' || preview.kind === 'video' || preview.kind === 'audio'
            ? t(isLocalFile ? 'files.largeMediaLocalHint' : 'files.largeMediaSshHint')
            : preview.kind === 'document'
              ? t('files.largeOfficeHint')
              : preview.kind === 'html' && preview.size > LARGE_TEXT_BYTES
                ? t('files.largeHtmlHint', { limit: LARGE_TEXT_BYTES / 1024 / 1024 })
                : preview.size > LARGE_TEXT_BYTES
                  ? t('files.largeOpensPart', { limit: LARGE_TEXT_BYTES / 1024 / 1024 })
                  : t('files.largeOpensSlowly')}</p>
          <div className="artifact-large-actions">
            <button type="button" className="primary-button" onClick={() => { setWhole(true); setPreview(undefined); setAttempt(value => value + 1); }}>{t('files.openAnyway')}</button>
            {isLocalFile && <button type="button" className="secondary-button" disabled={demo} onClick={() => void openExternal()}><ExternalLink size={13} />{t('files.openWithDefaultApp')}</button>}
            <button type="button" className="secondary-button" disabled={saving} onClick={() => void download('open')}><Download size={13} />{t('files.downloadAndOpen')}</button>
            <button type="button" className="secondary-button" disabled={saving} onClick={() => void download('saveAs')}><Download size={13} />{t('files.saveAs')}</button>
          </div>
        </div>
        : preview.kind === 'directory' ? <FolderTree workspace={workspace} root={preview.path} onOpen={(next, how) => onOpen(next, undefined, how)} />
          : showingOffice && preview.office ? <OfficePreview data={preview.office} />
          : showingCsv && csvSheets ? <SheetPreview sheets={csvSheets} />
          : canRenderMarkdown && !source ? <div className="markdown artifact-markdown"><ArtifactReferenceScope workspace={workspace} file={'path' in target ? preview.path : undefined}>
            <ArtifactMarkdown text={preview.text!} onOpen={open} inlineImages={'path' in target} html /></ArtifactReferenceScope></div>
          : showingHtml ? (preview.previewUrl
            ? <iframe key={preview.previewUrl} className="artifact-html" title={t('files.htmlPreview', { name: preview.name })}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups" src={preview.previewUrl} />
            : <iframe key={`${identity}:${attempt}`} className="artifact-html" title={t('files.htmlPreview', { name: preview.name })}
              sandbox="allow-scripts allow-forms allow-popups" srcDoc={preview.text} />)
          : preview.text === '' ? <p className="artifact-note">{t('files.emptyFile')}</p>
          : preview.text !== undefined && preview.kind !== 'document' ? <CodePreview className="artifact-text" text={preview.text} name={preview.name}
            highlight={prefs.previewHighlight && preview.kind !== 'text' && preview.size <= TEXT_OPEN_BYTES} lineNumbers={prefs.previewLineNumbers} wrap={wrap} focus={lines} />
          : preview.text !== undefined ? <pre className="artifact-text artifact-document" data-wrap={wrap}>{preview.text}</pre>
          : (preview.kind === 'image' || preview.kind === 'pdf' || preview.kind === 'video' || preview.kind === 'audio') && (preview.data || preview.previewUrl) ? <MediaPreview preview={preview} onExpand={() => setImageExpanded(true)} />
          : <div className="artifact-unavailable"><FileQuestion size={29} /><strong>{t(preview.truncated ? 'files.tooLarge' : 'files.unsupported')}</strong>
            <p>{t('files.downloadToOpen')}</p>
            <div className="artifact-large-actions">
              {isLocalFile ? (
                <button type="button" className="primary-button" disabled={demo} onClick={() => void openExternal()}><ExternalLink size={13} />{t('files.openWithDefaultApp')}</button>
              ) : (
                <button type="button" className="primary-button" disabled={saving} onClick={() => void download('open')}><Download size={13} />{t('files.downloadAndOpen')}</button>
              )}
              <button type="button" className="secondary-button" disabled={saving} onClick={() => void download('saveAs')}><Download size={13} />{t('files.saveAs')}</button>
            </div>
          </div>}
        {preview.truncated && preview.text !== undefined && !preview.notice && !showingHtml && !showingOffice && !showingCsv && <p className="artifact-note">{t('files.partial')}</p>}
      </>}
    </div>
    {imageExpanded && canExpandImage && <ImagePreviewDialog name={preview.name} readOriginal={readCurrentImage} download={() => downloadOriginal('open')} saveAs={saveOriginalAs}
      onClose={() => setImageExpanded(false)} />}
  </div>;
}

/** A folder opened in its own tab (a link to it): a tree of it, its folders opening in place. */
function FolderTree({ workspace, root, onOpen }: { workspace: Workspace; root: string; onOpen(path: string, how: TreeOpen): void }) {
  const [expanded, setExpanded] = useState<string[]>([]);
  const { platform, demo, vscode } = useSideFeed();
  return <FileTree workspaceId={workspace.id} local={workspace.kind === 'local'} platform={platform} demo={demo} vscode={vscode} root={root} expanded={expanded} onExpanded={setExpanded} onOpen={onOpen} refresh={0} />;
}
