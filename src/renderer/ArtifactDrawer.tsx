import { useEffect, useRef } from 'react';
import { ArrowLeft, X } from 'lucide-react';
import type { MessageAttachment, Workspace } from '../shared/types';
import type { LineRange, OpenPath } from './artifact-paths';
import { FileView } from './FileView';
import { usePanelEntrance } from './panel-entrance';
import { t } from '../shared/i18n';

export type ArtifactTarget = { path: string; lines?: LineRange } | { attachment: MessageAttachment };

interface DrawerProps {
  workspace: Workspace;
  sessionId: string;
  target: ArtifactTarget;
  canGoBack: boolean;
  onBack: () => void;
  onClose: () => void;
  onOpen: OpenPath;
}

/**
 * A file preview beside a transcript that is not a pane's (the handoff history dialog): a bar with back and close over
 * the side panel's file view (FileView). Conversations open files in the window's side panel instead (RightPanel.tsx).
 * Mounted with a fresh key on every navigation.
 */
export function ArtifactDrawer({ workspace, sessionId, target, canGoBack, onBack, onClose, onOpen }: DrawerProps) {
  const panel = useRef<HTMLElement>(null), closeButton = useRef<HTMLButtonElement>(null);
  usePanelEntrance(panel, 'artifact-drawer');
  useEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !panel.current?.contains(document.activeElement)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [onClose]);
  return <aside ref={panel} className="artifact-drawer" aria-label={t('files.filePreview')}>
    <div className="artifact-bar">
      <button type="button" className="icon-button" disabled={!canGoBack} aria-label={t('files.back')} onClick={onBack}><ArrowLeft size={16} /></button>
      <span>{t('files.filePreview')}</span>
      <button type="button" className="icon-button" ref={closeButton} aria-label={t('files.closeFilePreview')} onClick={onClose}><X size={17} /></button>
    </div>
    <FileView className="file-view" workspace={workspace} sessionId={sessionId} target={target} onClose={onClose}
      onOpen={(path, lines) => onOpen(path, lines)} />
  </aside>;
}
