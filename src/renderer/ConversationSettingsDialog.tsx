import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ChevronDown, Loader2, X } from 'lucide-react';
import type { SettingsFileValidation, SettingsOverrideSource } from '../shared/conversation-settings';
import type { ModelCatalog } from '../shared/model-catalog';
import { t, type MessageKey } from '../shared/i18n';
import type { CliKind } from '../shared/cli-kinds';
import { imeOwnsKey, isEnterKey } from './enter-key';

type Mode = 'draft' | 'resume' | 'edit';
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))
  .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');

/** The settings file of an agy conversation: agy's own wording (its settings.json, its check). */
const AGY_TEXT = {
  'conversationSettings.title': 'agy.settingsTitle', 'conversationSettings.placeholder': 'agy.settingsPlaceholder',
  'conversationSettings.help': 'agy.settingsHelp', 'conversationSettings.authorization': 'agy.settingsAuthorization',
  'conversationSettings.checkingCli': 'agy.settingsChecking',
} as const;
type SwappedKey = keyof typeof AGY_TEXT;
/** A Codex CLI conversation's: a TOML profile over config.toml, checked with --strict-config (codex/settings-file.ts). */
const CODEX_TEXT: Record<SwappedKey, MessageKey> = {
  'conversationSettings.title': 'codexSettings.title', 'conversationSettings.placeholder': 'codexSettings.placeholder',
  'conversationSettings.help': 'codexSettings.help', 'conversationSettings.authorization': 'codexSettings.authorization',
  'conversationSettings.checkingCli': 'codexSettings.checking',
};
/** Each CLI's own wording of the settings file, in place of Claude Code's (the common keys). */
const CLI_TEXT: Record<CliKind, Partial<Record<SwappedKey, MessageKey>>> = { claude: {}, agy: AGY_TEXT, codex: CODEX_TEXT };
export const settingsText = (key: SwappedKey, agent: CliKind = 'claude') => t(CLI_TEXT[agent][key] ?? key);

interface EditorProps {
  workspaceId: string;
  /** The folder's CLI (Claude Code when absent): the file is in that CLI's settings format. */
  agent?: CliKind;
  initial: string | null;
  mode: Mode;
  running?: boolean;
  onApply(file: string | null, catalog?: ModelCatalog): void | Promise<void>;
  onClose?(): void;
}

export function SettingsFileEditor({ workspaceId, agent, initial, mode, running, onApply, onClose }: EditorProps) {
  const [value, setValue] = useState(initial ?? '');
  const [validation, setValidation] = useState<SettingsFileValidation>();
  const [working, setWorking] = useState(false);
  const [checking, setChecking] = useState(false);
  const request = useRef(0);
  const composing = useRef(false);
  const active = useRef(true);
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  // The files applied before on this machine for this CLI (newest first): picked from a list, or a new path typed.
  const [recent, setRecent] = useState<string[]>([]);
  const [listOpen, setListOpen] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    window.desktop.recentSettingsFiles?.(workspaceId).then(files => { if (live) setRecent(files); }, () => {});
    return () => { live = false; };
  }, [workspaceId]);
  const pickRecent = (file: string) => {
    ++request.current;
    setValue(file);
    setValidation(undefined);
    setListOpen(false);
    input.current?.focus();
  };
  async function forget(file: string) {
    try {
      const files = await window.desktop.rememberSettingsFile(workspaceId, file, true);
      if (!active.current) return;
      setRecent(files);
      if (!files.length) { setListOpen(false); input.current?.focus(); }
    } catch (error) { setValidation({ settingsFile: null, overrides: [], error: errorText(error) }); }
  }
  // Arrows move between the list's files; Esc goes back to the path (and keeps the dialog or menu open).
  const listKey = (event: React.KeyboardEvent) => {
    const picks = [...list.current?.querySelectorAll<HTMLButtonElement>('.settings-file-recent-pick') ?? []];
    const at = picks.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      picks[Math.max(0, Math.min(picks.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault(); event.stopPropagation();
      setListOpen(false); input.current?.focus();
    }
  };

  useLayoutEffect(() => {
    active.current = true;
    const element = dialog.current;
    element?.showModal();
    input.current?.focus();
    return () => { active.current = false; element?.close(); };
  }, []);

  useEffect(() => {
    if (!value.trim()) { setChecking(false); return; }
    const generation = ++request.current;
    setChecking(true);
    const timer = setTimeout(async () => {
      try {
        const result = await window.desktop.inspectConversationSettings(workspaceId, value);
        if (request.current === generation) setValidation(result);
      } catch (error) {
        if (request.current === generation) setValidation({ settingsFile: null, overrides: [], error: errorText(error) });
      } finally {
        if (request.current === generation) setChecking(false);
      }
    }, 250);
    return () => { clearTimeout(timer); ++request.current; };
  }, [workspaceId, value]);

  async function apply(event?: FormEvent) {
    event?.preventDefault();
    if (working || composing.current) return;
    ++request.current;
    setChecking(false);
    setWorking(true);
    try {
      const result = await window.desktop.validateConversationSettings(workspaceId, value);
      if (!active.current) return;
      setValidation(result);
      if (result.error || result.issues?.length) return;
      await onApply(result.settingsFile, result.catalog);
      // Applied: first in this machine's list for next time (the path only).
      if (result.settingsFile) void window.desktop.rememberSettingsFile?.(workspaceId, result.settingsFile).catch(() => {});
      onClose?.();
    } catch (error) {
      setValidation({ settingsFile: null, overrides: [], error: errorText(error) });
    } finally { setWorking(false); }
  }

  const draft = mode === 'draft';
  const form = <div className="settings-file-form" aria-busy={working} onKeyDown={event => {
    if (draft && isEnterKey(event) && event.target === input.current && !event.defaultPrevented && !imeOwnsKey(event.nativeEvent, composing.current)) {
      event.preventDefault();
      event.stopPropagation();
      void apply();
    }
    if (event.key === 'Escape' && (working || imeOwnsKey(event.nativeEvent, composing.current))) {
      event.preventDefault();
      event.stopPropagation();
    }
  }}>
    {!draft && <div className="modal-header"><h2>{mode === 'resume' ? t('conversationSettings.resumeTitle') : settingsText('conversationSettings.title', agent)}</h2></div>}
    {mode === 'resume' && <p className="field-hint">{t('conversationSettings.resumeHint')}</p>}
    <div className="settings-file-content">
      <label className="field-label">
        {!draft && mode === 'resume' && settingsText('conversationSettings.title', agent)}
        <span className="settings-file-combo">
          <input ref={input} value={value} readOnly={working} aria-label={settingsText('conversationSettings.title', agent)}
            autoComplete="off" spellCheck={false} placeholder={settingsText('conversationSettings.placeholder', agent)}
            onChange={event => { ++request.current; setValue(event.currentTarget.value); setValidation(undefined); }}
            onCompositionStart={() => { composing.current = true; }}
            onCompositionEnd={() => { composing.current = false; }}
            onKeyDown={event => {
              if ((isEnterKey(event) || event.key === 'Escape') && imeOwnsKey(event.nativeEvent, composing.current)) event.preventDefault();
              else if (event.code === 'NumpadEnter' && event.nativeEvent.keyCode === 229) {
                event.preventDefault();
                if (draft) void apply(); else event.currentTarget.form?.requestSubmit();
              } else if (event.key === 'ArrowDown' && recent.length && !working) {
                event.preventDefault();
                setListOpen(true);
                requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>('.settings-file-recent-pick')?.focus());
              } else if (event.key === 'Escape' && listOpen) { event.preventDefault(); event.stopPropagation(); setListOpen(false); }
            }} />
          {recent.length > 0 && <button type="button" className="icon-button settings-file-recent-toggle" disabled={working}
            aria-label={t('conversationSettings.recentToggle')} title={t('conversationSettings.recentToggle')} aria-expanded={listOpen} aria-controls={`settings-recent-${workspaceId}`}
            onClick={() => setListOpen(open => !open)}><ChevronDown size={15} /></button>}
        </span>
      </label>
      {listOpen && recent.length > 0 && <div ref={list} id={`settings-recent-${workspaceId}`} className="settings-file-recent" role="listbox"
        aria-label={t('conversationSettings.recentList')} onKeyDown={listKey}>
        {recent.map(file => <div key={file} className="settings-file-recent-item" role="option" aria-selected={file === value.trim()} data-recent-file={file}>
          {/* The name first, then its folder (cut short): long paths still tell apart. */}
          <button type="button" className="settings-file-recent-pick" title={file} onClick={() => pickRecent(file)}>
            <code className="settings-file-recent-name">{file.slice(file.lastIndexOf('/') + 1)}</code>
            <code className="settings-file-recent-dir">{file.slice(0, file.lastIndexOf('/') + 1)}</code>
          </button>
          <button type="button" className="icon-button" aria-label={t('conversationSettings.recentRemove', { file })} title={t('conversationSettings.recentRemove', { file })}
            onClick={() => void forget(file)}><X size={13} /></button>
        </div>)}
        <p className="field-hint">{t('conversationSettings.recentHint')}</p>
      </div>}
      <p className="field-hint">{settingsText('conversationSettings.help', agent)}</p>
      <p className="field-hint">{settingsText('conversationSettings.authorization', agent)}</p>
      {running && <p className="field-hint">{t('conversationSettings.runningHint')}</p>}
      <div className="settings-file-result" aria-live="polite">
        {(working || checking) && <p role="status">{working ? settingsText('conversationSettings.checkingCli', agent) : t('conversationSettings.checking')}</p>}
        {!working && validation?.error && <p className="form-error" role="alert">{validation.error}</p>}
        {!working && !!validation?.issues?.length && <ul className="form-error" role="alert">
          {validation.issues.map((issue, index) => <li key={index}>
            <code>{issue.file}</code> <code>{issue.path}</code> <span>{issue.message}</span>
          </li>)}
        </ul>}
        {!working && !checking && validation && !validation.error && !validation.issues?.length && validation.settingsFile &&
          <p role="status">{t('conversationSettings.valid')}</p>}
        {!working && !!validation?.overrides.length && <>
          <p>{t('conversationSettings.preview')}</p>
          <ul>{validation.overrides.flatMap(source => source.items.map(item => <li key={source.file + item.key}><code>{item.key}</code></li>))}</ul>
        </>}
      </div>
    </div>
    <div className="modal-footer">
      <div className="spacer" />
      <button type="button" className="secondary-button" disabled={working} onClick={draft
        ? () => { ++request.current; setValue(''); setValidation(undefined); void onApply(null); } : onClose}>
        {t(draft ? 'conversationSettings.clear' : 'dialogs.cancel')}
      </button>
      <button type={draft ? "button" : "submit"} className="primary-button" disabled={working} onClick={draft ? () => void apply() : undefined}>
        {working && <Loader2 className="rotating" size={15} />}
        {t(draft ? 'conversationSettings.apply' : mode === 'resume' ? 'conversationSettings.resume' : 'dialogs.save')}
      </button>
    </div>
  </div>;

  return draft ? form : <dialog ref={dialog} className="modal settings-file-dialog" aria-label={mode === 'resume' ? t('conversationSettings.resumeTitle') : settingsText('conversationSettings.title', agent)}
    onCancel={event => { event.preventDefault(); if (!working && !composing.current) onClose?.(); }}><form onSubmit={apply}>{form}</form></dialog>;
}

const reason = (key: string) => {
  if (key.startsWith('statusLine.') || key === 'tui.status_line') return 'conversationSettings.statusLine';
  if (key === 'enableWorkflows') return 'conversationSettings.workflows';
  if (key === 'permissions.defaultMode') return 'conversationSettings.defaultMode';
  if (key === 'env.CLAUDE_CODE_PROMPT_CACHE_TTL' || key === 'env.CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL') return 'conversationSettings.cacheTtl';
};

export type OverrideDecision = 'accept' | 'cancel' | 'acceptAlways';

export function SettingsOverrideDialog({ sources, decide }: { sources: SettingsOverrideSource[]; decide(value: OverrideDecision): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="modal confirm-action settings-override-dialog" aria-label={t('conversationSettings.overrideTitle')}
    onCancel={event => { event.preventDefault(); decide('cancel'); }}>
    <form onSubmit={event => { event.preventDefault(); decide('accept'); }}>
      <div className="modal-header"><h2>{t('conversationSettings.overrideTitle')}</h2></div>
      <p className="modal-description">{t('conversationSettings.overrideIntro')}</p>
      <div className="settings-override-list">
        {sources.map(({ file, items }, index) => <section key={index}>
          <h3><code>{file}</code></h3>
          <ul>{items.map(({ key, userValue, lecternValue }) => {
            const help = reason(key);
            return <li key={key}><strong><code>{key}</code></strong>
              <dl><dt>{t('conversationSettings.userValue')}</dt><dd><code>{userValue}</code></dd>
                <dt>{t('conversationSettings.lecternValue')}</dt><dd><code>{lecternValue}</code></dd></dl>
              {help && <p className="field-hint">{t(help)}</p>}
            </li>;
          })}</ul>
        </section>)}
      </div>
      <div className="modal-footer">
        <button type="button" className="secondary-button" onClick={() => decide('acceptAlways')}>{t('conversationSettings.acceptAlways')}</button>
        <div className="spacer" />
        <button type="button" className="secondary-button" onClick={() => decide('cancel')}>{t('dialogs.cancel')}</button>
        <button type="submit" className="primary-button" autoFocus>{t('conversationSettings.accept')}</button>
      </div>
    </form>
  </dialog>;
}
