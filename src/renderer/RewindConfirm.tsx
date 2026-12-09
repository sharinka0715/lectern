import { useRef, useState } from 'react';
import { rewindChoices, type RewindChoice, type RewindMenu, type TurnAction } from '../shared/turn-controls';
import { t } from '../shared/i18n';
import { useAgentWords } from './agents';

const keys = {
  'Restore code and conversation': 'Both', 'Restore conversation': 'Conversation', 'Restore code': 'Code',
  'Summarize from here': 'SummarizeFrom', 'Summarize up to here': 'SummarizeUpTo', 'Never mind': 'NeverMind',
} as const satisfies Record<RewindChoice, string>;

/** The confirmation's code line ("The code will be restored -1 in a.txt."), in Lectern's words. */
export function rewindCodeNote(notes?: string[]): string | undefined {
  for (const note of notes ?? []) {
    const restored = /^The code will be restored (.+?) in (.+)\.$/u.exec(note);
    if (restored) return t('settings.rewindCodeRestored', { change: restored[1], files: restored[2] });
    if (/^The code (?:will be unchanged|has not changed)/u.test(note)) return t('settings.rewindCodeUnchanged');
  }
}
/** A warning or a checkpoint's code detail as Claude Code words it, translated when known. */
export function rewindText(text: string): string {
  if (/^Restored files go back whole/u.test(text)) return t('settings.rewindWarningWhole');
  if (/^Files that changed while commands ran can't be restored\.?$/u.test(text)) return t('settings.rewindWarningCommands');
  if (/^Rewinding does not affect files edited manually or via bash\.?$/u.test(text)) return t('settings.rewindWarningManual');
  if (text === 'No code changes') return t('settings.rewindNoCodeChanges');
  if (text === 'Code changes unknown') return t('settings.rewindCodeUnknown');
  const cant = /^Can't restore (.+) \(changed while a command ran\)$/u.exec(text);
  return cant ? t('settings.rewindCantRestore', { files: cant[1] }) : text;
}

/** The rewind confirmation: Claude Code's choices in its order, each with what it does. */
export function RewindConfirm({ menu, busy, act }: { menu: RewindMenu; busy: boolean; act: (action: TurnAction) => void }) {
  const words = useAgentWords();
  const [context, setContext] = useState('');
  // The code line shows only while a code choice is focused: keep the one seen for this prompt.
  const seen = useRef(new Map<string, string>());
  const note = rewindCodeNote(menu.notes);
  if (note && menu.message !== undefined) seen.current.set(menu.message, note);
  const code = menu.message !== undefined ? seen.current.get(menu.message) : note;
  const choices = rewindChoices(menu);
  const summary = (choice: RewindChoice) => choice.startsWith('Summarize');
  return <>
    <blockquote>{menu.message}</blockquote>
    <p>{t('settings.rewindChooseNote', words)}</p>
    {code && <p className="rewind-code-note" data-rewind-code>{code}</p>}
    <div className="rewind-options">{choices.map(choice => <button type="button" key={choice} disabled={busy} data-rewind-choice={choice}
      className={choice === 'Restore conversation' ? 'rewind-choice rewind-confirm' : 'rewind-choice'}
      onClick={() => act({ kind: 'restore', signature: menu.signature, choice, ...(summary(choice) && context.trim() && { context: context.trim() }) })}>
      <strong>{t(`settings.rewindChoice${keys[choice]}`)}</strong><small>{t(`settings.rewindNote${keys[choice]}`)}</small>
    </button>)}</div>
    {choices.some(summary) && <label className="rewind-context"><span>{t('settings.rewindContext')}</span>
      <input value={context} maxLength={2000} disabled={busy} placeholder={t('settings.rewindContextPlaceholder')} onChange={event => setContext(event.target.value.replace(/[\r\n]+/gu, ' '))}/></label>}
    {menu.warnings?.map(warning => <p className="rewind-warning" key={warning}>⚠ {rewindText(warning)}</p>)}
  </>;
}
