import { ArrowDown, ArrowUp, CornerDownLeft, History, ListOrdered, X } from 'lucide-react';
import type { TurnAction, TurnControls } from '../shared/turn-controls';
import './turn-controls.css';
import { t } from '../shared/i18n';
import { RewindConfirm, rewindText } from './RewindConfirm';
import { tip } from './Tooltip';

export function TurnPanel({ state, busy, act }: { state?: TurnControls; busy: boolean; act: (action: TurnAction) => void }) {
  const menu = state?.rewind;
  if (menu) return <section className="rewind-panel" aria-label={t('settings.rewindTitle')}>
    <header><History size={16}/><strong>{t('settings.rewindTitle')}</strong><button type="button" disabled={busy} aria-label={t('settings.cancelRewind')} onClick={() => act({kind:'cancelRewind', signature:menu.signature})}><X size={15}/></button></header>
    {menu.stage === 'checkpoint' ? <>
      <p>{t('settings.rewindPick')}</p>
      <div className="rewind-choices">{menu.rows.map((row, index) => <button type="button" key={index}
        disabled={busy || row.label === '(current)'} data-checkpoint={index} aria-current={index === menu.focused || undefined}
        onClick={() => act({kind:'checkpoint',signature:menu.signature,index})}>
        <span>{row.label === '(current)' ? t('settings.currentPoint') : row.label}
          {row.detail && <small className="rewind-detail" data-rewind-detail>{rewindText(row.detail)}</small>}</span>{index === menu.focused && <CornerDownLeft size={13}/>}
      </button>)}</div>
      <div className="rewind-navigation"><button type="button" disabled={busy} onClick={() => act({kind:'previous',signature:menu.signature})}><ArrowUp size={13}/>{t('settings.previousRow')}</button>
        <button type="button" disabled={busy} onClick={() => act({kind:'next',signature:menu.signature})}><ArrowDown size={13}/>{t('settings.nextRow')}</button></div>
    </> : <RewindConfirm menu={menu} busy={busy} act={act}/>}
  </section>;
  if (!state?.queued.length) return null;
  return <section className="turn-queue" aria-label={t('settings.queueLabel')}><header><ListOrdered size={15}/><strong>{t('settings.waitingToSend')}</strong>
    {/* Taken back into the box (the native Up), the reply goes on; not while compacting (Claude Code keeps no text then). */}
    {!state.compacting && <button type="button" data-withdraw-queue disabled={!state.running || busy} {...tip(t('settings.withdrawQueue'), t('settings.withdrawQueueTip'))}
      onClick={() => act({kind:'withdrawQueue'})}>{t('settings.withdrawQueue')}</button>}
    {state.compacting ? <span className="turn-queue-note">{t('settings.sendAfterCompact')}</span>
      : state.queueSending ? <span className="turn-queue-note" data-queue-sending>{t('settings.queueSending')}</span>
      : <button type="button" disabled={!state.running || busy} onClick={() => act({kind:'flushQueue'})}>{t('settings.flushQueue')}</button>}
  </header><ol>{state.queued.map((text, index) => <li key={index}>{text}</li>)}</ol></section>;
}
