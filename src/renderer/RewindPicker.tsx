import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { SessionSnapshot } from '../shared/types';
import './turn-controls.css';
import { t } from '../shared/i18n';

interface Props {
  snapshot: SessionSnapshot; busy: boolean; onClose(): void;
  onLoadEarlier(): Promise<void>; onSelect(uuid: string): Promise<void>;
}

export function RewindPicker({snapshot, busy, onClose, onLoadEarlier, onSelect}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { const d = dialog.current!; d.showModal(); return () => d.close(); }, []);
  const prompts = snapshot.messages.filter(m => m.role === 'user' && m.rewindUuid).reverse();
  const run = async (operation: () => Promise<void>) => {
    if (busy || loading) return;
    setLoading(true); setError('');
    try { await operation(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  };
  return <dialog className="modal rewind-picker rewind-panel" ref={dialog} aria-label={t('composer.rewindPicker')} onCancel={e => {e.preventDefault(); onClose();}}>
    <div className="modal-header"><h2>{t('composer.rewindPicker')}</h2>
      <button type="button" className="icon-button" onClick={onClose} aria-label={t('composer.closeRewindPicker')}><X size={15}/></button></div>
    <p>{t('composer.rewindPickerHelp')}</p>
    {/* A steer (Codex CLI) is listed where Codex lists it, but cannot be chosen: why, under its text. */}
    <div className="rewind-choices">{prompts.map(m => <button type="button" disabled={busy || loading || m.steer} key={m.rewindUuid} data-rewind-uuid={m.rewindUuid}
      {...(m.steer && { 'data-rewind-steer': '', title: t('codexCommands.rewindSteerReason') })}
      onClick={() => void run(() => onSelect(m.rewindUuid!))}><span>{m.text}{m.steer && <em className="rewind-steer-note">{t('codexCommands.rewindSteerReason')}</em>}</span>
      <small title={m.rewindUuid}>{m.timestamp && new Date(m.timestamp).toLocaleTimeString()}<br/>{m.rewindUuid!.slice(0,8)}</small></button>)}</div>
    {!prompts.length && <p>{t('composer.noRewindTargets')}</p>}
    {snapshot.historyPage?.hasOlder && <button type="button" disabled={busy || loading} onClick={() => void run(onLoadEarlier)}>{t('composer.loadEarlier')}</button>}
    {error && <p role="alert">{error}</p>}
  </dialog>;
}
