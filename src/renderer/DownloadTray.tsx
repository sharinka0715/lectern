import { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronUp, ExternalLink, FolderOpen, Trash2, X } from 'lucide-react';
import type { DownloadItem } from '../shared/downloads';
import { t } from '../shared/i18n';
import { showToast } from './ContextMenu';
import './download-tray.css';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function errorText(error: unknown): string {
  return String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

/** Floating bottom-right download progress panel shared across all Lectern download entry points. */
export function DownloadTray() {
  const [items, setItems] = useState<DownloadItem[]>([]);
  const [collapsed, setCollapsed] = useState(false);
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    let mounted = true;
    void window.desktop.getDownloads?.().then(list => { if (mounted) setItems(list); }).catch(() => {});
    const off = window.desktop.onDownloads?.(next => {
      setItems(prev => {
        // Automatically expand when a new active download starts.
        const hasNewActive = next.some(n => (n.status === 'preparing' || n.status === 'downloading')
          && !prev.some(p => p.id === n.id));
        if (hasNewActive) setCollapsed(false);
        return next;
      });
    });
    return () => { mounted = false; off?.(); };
  }, []);

  const activeCount = items.filter(i => i.status === 'preparing' || i.status === 'downloading').length;
  const hasError = items.some(i => i.status === 'error');
  const hasFinished = items.some(i => i.status !== 'preparing' && i.status !== 'downloading');

  // Auto-dismiss once every download finished cleanly and the pointer is not hovering over the tray.
  useEffect(() => {
    if (items.length === 0 || activeCount > 0 || hasError || hovered) return;
    const id = window.setTimeout(() => {
      void window.desktop.clearDownloads?.().catch(() => {});
    }, 4000);
    return () => window.clearTimeout(id);
  }, [items, activeCount, hasError, hovered]);

  if (items.length === 0) return null;

  const safeRun = (fn: () => Promise<void>) => {
    void fn().catch(err => showToast(errorText(err), 4000));
  };

  return (
    <aside
      className="download-tray"
      role="region"
      aria-label={t('files.downloadManagerTitle')}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <header className="download-tray-head">
        <div className="download-tray-title">
          <span>{t('files.downloadManagerTitle')}</span>
          {activeCount > 0 && <span className="download-tray-badge">{activeCount}</span>}
        </div>
        <div className="download-tray-actions">
          <button
            type="button"
            className="download-tray-icon"
            title={t('files.downloadOpenFolder')}
            aria-label={t('files.downloadOpenFolder')}
            onClick={() => safeRun(() => window.desktop.openDownloadsFolder())}
          >
            <FolderOpen size={14} aria-hidden="true" />
          </button>
          {hasFinished && (
            <button
              type="button"
              className="download-tray-icon"
              title={t('files.downloadClearFinished')}
              aria-label={t('files.downloadClearFinished')}
              onClick={() => safeRun(() => window.desktop.clearDownloads())}
            >
              <Trash2 size={13} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="download-tray-icon"
            title={t(collapsed ? 'sidebar.expand' : 'sidebar.collapse')}
            aria-label={t(collapsed ? 'sidebar.expand' : 'sidebar.collapse')}
            onClick={() => setCollapsed(v => !v)}
          >
            {collapsed ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
          </button>
        </div>
      </header>

      {!collapsed && (
        <ul className="download-tray-list">
          {items.map(item => {
            const active = item.status === 'preparing' || item.status === 'downloading';
            const total = item.totalBytes;
            const pct = total && total > 0
              ? Math.min(100, Math.round((item.receivedBytes / total) * 100))
              : item.status === 'done' ? 100 : undefined;
            const statusText = item.status === 'preparing'
              ? t('files.downloadPreparing')
              : item.status === 'downloading'
                ? [
                    total !== undefined ? `${formatBytes(item.receivedBytes)} / ${formatBytes(total)}` : formatBytes(item.receivedBytes),
                    pct !== undefined ? `${pct}%` : undefined,
                    item.speedBps && item.speedBps > 0 ? `${formatBytes(item.speedBps)}/s` : undefined,
                  ].filter(Boolean).join(' · ')
                : item.status === 'done'
                  ? [
                      item.revealedInstead ? t('files.downloadDoneSafeReveal')
                        : item.autoOpen ? t('files.downloadDoneOpened') : t('files.downloadDone'),
                      total !== undefined ? formatBytes(total) : item.receivedBytes > 0 ? formatBytes(item.receivedBytes) : undefined,
                    ].filter(Boolean).join(' · ')
                  : item.status === 'cancelled'
                    ? t('files.downloadCancelled')
                    : `${t('files.downloadFailed')}${item.error ? ` · ${item.error}` : ''}`;

            return (
              <li key={item.id} className="download-row" data-status={item.status}>
                <div className="download-row-top">
                  <span className="download-row-name" title={item.destination || item.name}>{item.name}</span>
                  <div className="download-row-btns">
                    {active && (
                      <button
                        type="button"
                        className="download-tray-icon"
                        title={t('files.downloadCancel')}
                        aria-label={t('files.downloadCancel')}
                        onClick={() => safeRun(() => window.desktop.cancelDownload(item.id))}
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    )}
                    {item.status === 'done' && (
                      <>
                        <button
                          type="button"
                          className="download-tray-icon"
                          title={t('files.downloadOpenFile')}
                          aria-label={t('files.downloadOpenFile')}
                          onClick={() => safeRun(() => window.desktop.openDownloadedFile(item.id))}
                        >
                          <ExternalLink size={13} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          className="download-tray-icon"
                          title={t('files.downloadRevealFile')}
                          aria-label={t('files.downloadRevealFile')}
                          onClick={() => safeRun(() => window.desktop.revealDownloadedFile(item.id))}
                        >
                          <FolderOpen size={13} aria-hidden="true" />
                        </button>
                      </>
                    )}
                    {!active && (
                      <button
                        type="button"
                        className="download-tray-icon"
                        title={t('files.downloadDismiss')}
                        aria-label={t('files.downloadDismiss')}
                        onClick={() => safeRun(() => window.desktop.dismissDownload(item.id))}
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </div>

                {active && (
                  <div
                    className="download-bar"
                    role="progressbar"
                    aria-label={item.name}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={pct ?? 0}
                    data-indeterminate={pct === undefined || undefined}
                  >
                    <i style={pct !== undefined ? { width: `${pct}%` } : undefined} />
                  </div>
                )}

                <div className="download-row-meta">
                  {item.status === 'done' && <Check size={11} className="download-done-icon" aria-hidden="true" />}
                  <span className="download-row-status" title={statusText}>{statusText}</span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
