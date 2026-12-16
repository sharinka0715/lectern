import { Copy, Download, FileText, FolderOpen } from 'lucide-react';
import type { ArtifactEntry } from '../shared/types';
import { t } from '../shared/i18n';
import { copyWithToast, type MenuEntry } from './ContextMenu';
import { revealLabel } from './sidebar-menus';

export interface FileTreeMenuOptions {
  workspaceId: string;
  local?: boolean;
  platform?: string;
  demo?: boolean;
  open: boolean;
  onToggle(path: string): void;
  onOpen(path: string, how: { keep?: boolean; beside?: boolean }): void;
  onCopy?(text: string): unknown;
  onReveal?(workspaceId: string, path: string): unknown;
  onDownload?(workspaceId: string, path: string): unknown;
}

/** Right-click entries for a row in the right-panel file explorer (FileTree). */
export function fileTreeMenu(entry: ArtifactEntry, options: FileTreeMenuOptions): MenuEntry[] {
  const { workspaceId, local = false, platform = '', demo = false, open, onToggle, onOpen } = options;
  const copy = options.onCopy ?? (text => copyWithToast(text));
  const reveal = options.onReveal ?? ((id, path) => window.desktop.revealArtifact(id, path));
  const download = options.onDownload ?? ((id, path) => window.desktop.downloadArtifact(id, path));
  const folder = entry.kind === 'directory';
  return [
    folder ? { label: t(open ? 'files.collapseFolder' : 'files.expandFolder'), icon: <FolderOpen size={14} />, onSelect: () => onToggle(entry.path) }
      : { label: t('files.preview'), icon: <FileText size={14} />, onSelect: () => onOpen(entry.path, {}) },
    !folder && { label: t('files.keepOpen'), icon: <FileText size={14} />, onSelect: () => onOpen(entry.path, { keep: true }) },
    !folder && { label: t('files.openBeside'), icon: <FileText size={14} />, onSelect: () => onOpen(entry.path, { keep: true, beside: true }) },
    'separator',
    { label: t('files.copyPath'), icon: <Copy size={14} />, onSelect: () => copy(entry.path) },
    { label: t('files.copyName'), icon: <Copy size={14} />, onSelect: () => copy(entry.name) },
    local
      ? { label: revealLabel(platform), icon: <FolderOpen size={14} />, disabled: demo, onSelect: () => reveal(workspaceId, entry.path) }
      : !folder && { label: t('files.download'), icon: <Download size={14} />, onSelect: () => download(workspaceId, entry.path) },
  ].filter(Boolean) as MenuEntry[];
}
