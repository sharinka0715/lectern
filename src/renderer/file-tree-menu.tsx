import { Copy, Download, ExternalLink, FileText, FolderOpen } from 'lucide-react';
import type { ArtifactEntry } from '../shared/types';
import { t } from '../shared/i18n';
import { copyWithToast, showToast, type MenuEntry } from './ContextMenu';
import { revealLabel } from './sidebar-menus';
import { VsCodeIcon } from './VsCodeIcon';

export interface FileTreeMenuOptions {
  workspaceId: string;
  local?: boolean;
  platform?: string;
  demo?: boolean;
  vscode?: boolean;
  open: boolean;
  onToggle(path: string): void;
  onOpen(path: string, how: { keep?: boolean; beside?: boolean }): void;
  onCopy?(text: string): unknown;
  onReveal?(workspaceId: string, path: string): unknown;
  onOpenExternal?(workspaceId: string, path: string): unknown;
  onDownload?(workspaceId: string, path: string, mode?: 'open' | 'saveAs'): unknown;
  onOpenInVsCode?(workspaceId: string, path: string, kind: 'file' | 'directory'): unknown;
}

/** Right-click entries for a row in the right-panel file explorer (FileTree). */
export function fileTreeMenu(entry: ArtifactEntry, options: FileTreeMenuOptions): MenuEntry[] {
  const { workspaceId, local = false, platform = '', demo = false, vscode = false, open, onToggle, onOpen } = options;
  const copy = options.onCopy ?? (text => copyWithToast(text));
  const reveal = options.onReveal ?? ((id, path) => window.desktop.revealArtifact(id, path));
  const openExternal = options.onOpenExternal ?? ((id, path) => {
    void window.desktop.openArtifactExternal(id, path).catch(error => {
      const msg = String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
      showToast(msg, 4500);
    });
  });
  const download = options.onDownload ?? ((id, path, mode = 'open') => window.desktop.downloadArtifact(id, path, { mode }));
  const openInVsCode = options.onOpenInVsCode ?? ((id, path, kind) => {
    void window.desktop.openArtifactInVsCode(id, path, { kind }).catch(error => {
      const msg = String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
      showToast(msg, 4500);
    });
  });
  const folder = entry.kind === 'directory';
  return [
    folder ? { label: t(open ? 'files.collapseFolder' : 'files.expandFolder'), icon: <FolderOpen size={14} />, onSelect: () => onToggle(entry.path) }
      : { label: t('files.preview'), icon: <FileText size={14} />, onSelect: () => onOpen(entry.path, {}) },
    !folder && { label: t('files.keepOpen'), icon: <FileText size={14} />, onSelect: () => onOpen(entry.path, { keep: true }) },
    !folder && { label: t('files.openBeside'), icon: <FileText size={14} />, onSelect: () => onOpen(entry.path, { keep: true, beside: true }) },
    'separator',
    { label: t('files.copyPath'), icon: <Copy size={14} />, onSelect: () => copy(entry.path) },
    { label: t('files.copyName'), icon: <Copy size={14} />, onSelect: () => copy(entry.name) },
    vscode && { label: t('files.openInVsCode'), icon: <VsCodeIcon size={14} />, disabled: demo, onSelect: () => openInVsCode(workspaceId, entry.path, entry.kind) },
    ...(local
      ? [
          !folder && { label: t('files.openWithDefaultApp'), icon: <ExternalLink size={14} />, disabled: demo, onSelect: () => openExternal(workspaceId, entry.path) },
          { label: revealLabel(platform), icon: <FolderOpen size={14} />, disabled: demo, onSelect: () => reveal(workspaceId, entry.path) },
        ]
      : !folder ? [
          { label: t('files.downloadAndOpen'), icon: <Download size={14} />, onSelect: () => download(workspaceId, entry.path, 'open') },
          { label: t('files.saveAs'), icon: <Download size={14} />, onSelect: () => download(workspaceId, entry.path, 'saveAs') },
        ] : []),
  ].filter(Boolean) as MenuEntry[];
}
