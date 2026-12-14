import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react';
import { ChevronRight, Copy, Download, File, FileCode, FileImage, FileJson, FileText, Folder, FolderOpen } from 'lucide-react';
import type { ArtifactEntry } from '../shared/types';
import { copyWithToast, showContextMenu } from './ContextMenu';
import { fileKind, type FileKind } from './file-kind';
import { t } from '../shared/i18n';
import './file-tree.css';

/** How a file was asked for: a click previews it, a double click, Enter or a middle click keeps it, Ctrl/⌘ beside. */
export interface TreeOpen { keep?: boolean; beside?: boolean }
type Listing = { entries: ArtifactEntry[]; nextOffset?: number; loading?: boolean; error?: string };
type Row = { kind: 'entry'; entry: ArtifactEntry; depth: number } | { kind: 'note'; path: string; depth: number; text: string; more?: boolean; error?: boolean };

const ROOT = '.';
const parentOf = (path: string) => { const slash = path.lastIndexOf('/'); return slash < 0 ? ROOT : path.slice(0, slash); };
const message = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
const fileIcons: Record<FileKind, typeof File> = { script: FileCode, data: FileJson, doc: FileText, style: FileCode, media: FileImage, other: File };

interface Props {
  workspaceId: string;
  /** The folder shown (its entries at the top level): the conversation's working folder by default. */
  root?: string;
  /** The folders shown open (the tab keeps them: restored after a restart). */
  expanded: readonly string[];
  onExpanded(paths: string[]): void;
  onOpen(path: string, how: TreeOpen): void;
  /** Changes to read every listing shown again (the path row's 刷新). */
  refresh: number;
  /** Files this conversation changed, by path within the folder: M changed, A new. */
  changes?: ReadonlyMap<string, 'M' | 'A'>;
  /** The number of items listed, for the path row. */
  onCount?(count: number): void;
}

/**
 * The conversation's folder as a tree, after VS Code's explorer (UI v3, V04): 22-high rows, 8 a level, an arrow before
 * a folder, an icon coloured by kind, guide lines at each level while the pointer or the focus is in the tree. A
 * folder's contents are read when it opens, a page at a time. The keyboard moves as in a tree (arrows, Home, End,
 * a letter to the next name starting with it); Enter and a double click keep a file open, a click or Space preview it.
 */
export function FileTree({ workspaceId, root = ROOT, expanded, onExpanded, onOpen, refresh, changes, onCount }: Props) {
  const [listings, setListings] = useState<ReadonlyMap<string, Listing>>(new Map());
  const [selected, setSelected] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const tree = useRef<HTMLDivElement>(null);
  const requested = useRef(new Map<string, number>());
  const open = useMemo(() => new Set(expanded), [expanded]);
  const load = useCallback(async (path: string, offset = 0) => {
    const id = (requested.current.get(path) ?? 0) + 1;
    requested.current.set(path, id);
    const current = (previous: ReadonlyMap<string, Listing>): Listing => previous.get(path) ?? { entries: [] };
    setListings(previous => new Map(previous).set(path, { ...current(previous), loading: true, error: undefined }));
    try {
      // Pages come sorted (artifacts.ts, shared/file-order's compareFileEntries: the order of @ completion, the folder
      // picker and the changed files too), each following on from the one before: appended as they are.
      const next = await window.desktop.listArtifactDirectory(workspaceId, path === ROOT ? undefined : path, offset || undefined);
      if (requested.current.get(path) !== id) return;
      setListings(previous => {
        const old = current(previous), seen = new Set(old.entries.map(entry => entry.path));
        const entries = offset ? [...old.entries, ...next.entries.filter(entry => !seen.has(entry.path))] : next.entries;
        return new Map(previous).set(path, { entries, nextOffset: next.nextOffset });
      });
    } catch (error) {
      if (requested.current.get(path) === id) setListings(previous => new Map(previous).set(path, { ...current(previous), loading: false, error: message(error) }));
    }
  }, [workspaceId]);

  // The rows shown: each open folder's entries under it (a folder under a closed one is not read until it shows).
  const { rows, wanted } = useMemo(() => {
    const rows: Row[] = [], wanted: string[] = [];
    const walk = (path: string, depth: number) => {
      const listing = listings.get(path);
      if (!listing) { wanted.push(path); rows.push({ kind: 'note', path, depth, text: t('files.reading') }); return; }
      for (const entry of listing.entries) {
        rows.push({ kind: 'entry', entry, depth });
        if (entry.kind === 'directory' && open.has(entry.path)) walk(entry.path, depth + 1);
      }
      if (listing.error) rows.push({ kind: 'note', path, depth, text: listing.error, error: true });
      else if (listing.loading && !listing.entries.length) rows.push({ kind: 'note', path, depth, text: t('files.reading') });
      else if (!listing.entries.length) rows.push({ kind: 'note', path, depth, text: t('files.emptyFolder') });
      if (listing.nextOffset !== undefined) rows.push({ kind: 'note', path, depth, text: t(listing.loading ? 'files.loadingMore' : 'files.loadMore'), more: true });
    };
    walk(root, 0);
    return { rows, wanted };
  }, [listings, open, root]);
  useEffect(() => { for (const path of wanted) void load(path); }, [wanted, load]);
  // 刷新: every folder read so far, again.
  const shownRefresh = useRef(refresh);
  useEffect(() => {
    if (shownRefresh.current === refresh) return;
    shownRefresh.current = refresh;
    for (const path of listings.keys()) void load(path);
  }, [refresh, listings, load]);
  const rootCount = listings.get(root)?.entries.length;
  useEffect(() => { if (rootCount !== undefined) onCount?.(rootCount); }, [rootCount, onCount]);

  const entries = useMemo(() => rows.flatMap(row => row.kind === 'entry' ? [row] : []), [rows]);
  const toggle = (path: string) => onExpanded(open.has(path) ? expanded.filter(item => item !== path) : [...expanded, path]);
  const current = focused ?? selected ?? entries[0]?.entry.path;
  const moveTo = (path: string | undefined) => { if (path) setFocused(path); };
  // The keyboard's row follows the focus (a roving tabindex: one row in the Tab order).
  const keyed = useRef(false);
  useEffect(() => {
    if (!keyed.current || !focused) return;
    keyed.current = false;
    const row = tree.current?.querySelector<HTMLElement>(`[data-entry-path="${CSS.escape(focused)}"]`);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest' });
  }, [focused]);
  function choose(entry: ArtifactEntry, how: TreeOpen & { preview?: boolean }) {
    setSelected(entry.path);
    setFocused(entry.path);
    if (entry.kind === 'directory') toggle(entry.path);
    else onOpen(entry.path, { keep: how.keep, beside: how.beside });
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const at = entries.findIndex(row => row.entry.path === current), row = entries[at];
    const go = (index: number) => { keyed.current = true; moveTo(entries[Math.max(0, Math.min(entries.length - 1, index))]?.entry.path); };
    const isOpen = row?.entry.kind === 'directory' && open.has(row.entry.path);
    let handled = true;
    if (event.key === 'ArrowDown') go(at + 1);
    else if (event.key === 'ArrowUp') go(at - 1);
    else if (event.key === 'Home') go(0);
    else if (event.key === 'End') go(entries.length - 1);
    else if (event.key === 'ArrowRight' && row?.entry.kind === 'directory') { if (isOpen) go(at + 1); else toggle(row.entry.path); }
    else if (event.key === 'ArrowLeft' && row) {
      if (isOpen) toggle(row.entry.path);
      else { keyed.current = true; moveTo(entries.find(item => item.entry.path === parentOf(row.entry.path))?.entry.path); }
    } else if (event.key === 'Enter' && row) choose(row.entry, { keep: true });
    else if (event.key === ' ' && row) choose(row.entry, {});
    else if (event.key.length === 1 && /\S/.test(event.key)) {
      // A letter: the next name starting with it, round.
      const letter = event.key.toLocaleLowerCase(), order = [...entries.slice(at + 1), ...entries.slice(0, at + 1)];
      const next = order.find(item => item.entry.name.toLocaleLowerCase().startsWith(letter));
      if (next) { keyed.current = true; moveTo(next.entry.path); } else handled = false;
    } else handled = false;
    if (handled) { event.preventDefault(); event.stopPropagation(); }
  }
  function menu(event: MouseEvent, entry: ArtifactEntry) {
    setSelected(entry.path);
    showContextMenu(event, [
      entry.kind === 'directory' ? { label: t(open.has(entry.path) ? 'files.collapseFolder' : 'files.expandFolder'), icon: <FolderOpen size={14} />, onSelect: () => toggle(entry.path) }
        : { label: t('files.preview'), icon: <FileText size={14} />, onSelect: () => onOpen(entry.path, {}) },
      entry.kind !== 'directory' && { label: t('files.keepOpen'), icon: <FileText size={14} />, onSelect: () => onOpen(entry.path, { keep: true }) },
      entry.kind !== 'directory' && { label: t('files.openBeside'), icon: <FileText size={14} />, onSelect: () => onOpen(entry.path, { keep: true, beside: true }) },
      'separator',
      { label: t('files.copyPath'), icon: <Copy size={14} />, onSelect: () => copyWithToast(entry.path) },
      { label: t('files.copyName'), icon: <Copy size={14} />, onSelect: () => copyWithToast(entry.name) },
      entry.kind !== 'directory' && { label: t('files.download'), icon: <Download size={14} />, onSelect: () => window.desktop.downloadArtifact(workspaceId, entry.path) },
    ], entry.name);
  }
  // The guide of the folder the selection is in is the stronger one.
  const selectedParent = selected === undefined ? undefined : parentOf(selected);
  const rootDepth = root === ROOT ? 0 : root.split('/').filter(Boolean).length;
  const guides = (path: string, depth: number) => Array.from({ length: depth }, (_, level) => {
    const folder = path.split('/').slice(0, rootDepth + level + 1).join('/');
    return <i key={level} className="tree-guide" style={{ '--level': level } as CSSProperties} data-active={folder === selectedParent || undefined} aria-hidden="true" />;
  });
  return <div ref={tree} className="file-tree" role="tree" aria-label={t('files.tree')} onKeyDown={onKeyDown}
    onClick={event => { if (event.target === event.currentTarget) { setSelected(undefined); setFocused(undefined); } }}>
    {rows.map(row => {
      if (row.kind === 'note') return <div key={`note:${row.path}:${row.text}`} className="tree-row tree-note" role="none" data-error={row.error || undefined}
        style={{ '--depth': row.depth } as CSSProperties}>
        {guides(row.path + '/x', row.depth)}<span className="tree-twistie" />
        {row.more ? <button type="button" className="tree-more" onClick={() => void load(row.path, listings.get(row.path)?.entries.length)}>{row.text}</button>
          : <span className="tree-name">{row.text}</span>}
      </div>;
      const { entry, depth } = row, folder = entry.kind === 'directory', isOpen = folder && open.has(entry.path);
      const kind = folder ? undefined : fileKind(entry.name), Icon = folder ? (isOpen ? FolderOpen : Folder) : fileIcons[kind!];
      const change = folder ? undefined : changes?.get(entry.path);
      return <div key={entry.path} className="tree-row" role="treeitem" aria-level={depth + 1} aria-expanded={folder ? isOpen : undefined}
        aria-selected={entry.path === selected} tabIndex={entry.path === current ? 0 : -1} data-entry-path={entry.path} data-entry-kind={entry.kind} data-change={change}
        style={{ '--depth': depth } as CSSProperties} title={entry.path}
        onClick={event => { if (event.button === 0) choose(entry, { beside: event.ctrlKey || event.metaKey }); }}
        onDoubleClick={() => { if (!folder) onOpen(entry.path, { keep: true }); }}
        onAuxClick={event => { if (event.button === 1 && !folder) { event.preventDefault(); onOpen(entry.path, { keep: true }); } }}
        onFocus={() => setFocused(entry.path)} onContextMenu={event => menu(event, entry)}>
        {guides(entry.path, depth)}
        <span className="tree-twistie" aria-hidden="true">{folder && <ChevronRight size={14} />}</span>
        <Icon className="tree-icon" data-kind={kind} size={16} strokeWidth={1.75} aria-hidden="true" />
        <span className="tree-name">{entry.name}</span>
        {change && <span className="tree-badge">{change}</span>}
      </div>;
    })}
  </div>;
}
