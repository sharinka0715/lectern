import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { t } from '../../shared/i18n';
import { normalizeColor } from '../../shared/theme/color';
import { contrastWarnings } from '../../shared/theme/derive';
import { isPreset, presetIds, presetLabel } from '../../shared/theme/presets';
import { resolveTheme, type ThemeDefinition } from '../../shared/theme/resolve';
import { normalizeThemeName, type NamedTheme } from '../../shared/theme/theme-file';
import { allowsAlpha, groupLabel, isAnsi, modes, tokenGroups, tokenLabel, type Token, type TokenGroup } from '../../shared/theme/tokens';
import { prefersReducedMotion } from '../content-fade';
import { setDesktop } from '../desktop-state';
import { displayedMode, previewTheme, saveCustomTheme } from './runtime';

const groups = Object.keys(tokenGroups) as TokenGroup[];

function ColorRow({ token, color, overridden, change }: {
  token: Token;
  color?: string;
  overridden: boolean;
  change(color?: string): void;
}) {
  const [text, setText] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  const id = useId();
  const label = t(tokenLabel(token));
  const alpha = allowsAlpha(token);
  const ansi = isAnsi(token);
  function update(value?: string) {
    change(value);
    setText(undefined);
    setInvalid(false);
  }
  function commit() {
    if (text === undefined || text === color) { setText(undefined); setInvalid(false); return; }
    if (ansi && !text.trim()) { update(); return; }
    const next = normalizeColor(text, alpha);
    if (next) update(next);
    else setInvalid(true);
  }
  return <div className="theme-color-row" data-token={token}>
    <label className="theme-color-label" htmlFor={id}>{label}</label>
    {!alpha && <input type="color" className="theme-color-picker" aria-label={t('theme.pickColor', { name: label })} value={color ?? '#000000'}
      onChange={event => update(event.currentTarget.value)} />}
    <input id={id} type="text" className="theme-hex" value={text ?? color ?? ''} placeholder={ansi ? t('theme.default') : undefined}
      aria-invalid={invalid || undefined} spellCheck={false} autoComplete="off"
      onChange={event => { setText(event.currentTarget.value); setInvalid(false); }}
      onBlur={commit} onKeyDown={event => {
        if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); commit(); }
      }} />
    {overridden && <button type="button" className="icon-button theme-color-reset" aria-label={t('theme.reset')} title={t('theme.reset')}
      onClick={() => update()}><RotateCcw size={14} aria-hidden="true" /></button>}
  </div>;
}

function Sample() {
  return <section className="theme-sample">
    <h4>{t('theme.sample')}</h4>
    <div className="theme-sample-content">
      <div className="theme-sample-bubble">{t('theme.sampleBubble')}</div>
      <div>{t('theme.sampleReply')}</div>
      <div className="theme-sample-controls">
        <span className="theme-sample-secondary">{t('theme.token_secondary_text')}</span>
        <span className="theme-sample-muted">{t('theme.token_muted')}</span>
        <span className="theme-sample-link">{t('theme.sampleLink')}</span>
      </div>
      <div className="theme-sample-controls">
        <span className="theme-sample-primary">{t('theme.token_action')}</span>
        <span className="theme-sample-accent">{t('theme.token_accent')}</span>
        <span className="theme-sample-raised">{t('theme.token_surface_raised')}</span>
      </div>
      <div className="theme-sample-warning">{t('theme.sampleWarning')}</div>
      <pre className="theme-sample-code"><code>
        <span className="theme-code-keyword">const</span>{' '}
        <span className="theme-code-title">note</span>{': '}
        <span className="theme-code-type">Note</span>{' = { '}
        <span className="theme-code-attr">title</span>{': '}
        <span className="theme-code-string">"Lectern"</span>{', '}
        <span className="theme-code-attr">id</span>{': '}
        <span className="theme-code-number">42</span>{' }; '}
        <span className="theme-code-comment">// …</span>
      </code></pre>
      <div className="theme-sample-controls">
        <span className="theme-sample-danger">{t('theme.sampleError')}</span>
        <span className="theme-sample-success">{t('theme.sampleSuccess')}</span>
        <span className="theme-sample-dots">
          {(['live', 'signal', 'danger-dot', 'unread-dot'] as const).map(token =>
            <span key={token} title={t(tokenLabel(token))} style={{ background: 'var(--' + token + ')' }} />)}
        </span>
      </div>
      <pre className="theme-sample-terminal"><code>$ claude --resume</code></pre>
    </div>
  </section>;
}

export function ThemeEditor({ initial, close }: { initial: NamedTheme & { id?: string }; close(): void }) {
  const [name, setName] = useState(initial.name);
  const [draft, setDraft] = useState<ThemeDefinition>({ base: initial.base, light: initial.light, dark: initial.dark });
  const [mode, setMode] = useState(() => displayedMode());
  const [error, setError] = useState('');
  const editor = useRef<HTMLElement>(null);
  const resolved = useMemo(() => resolveTheme(draft), [draft]);
  const warnings = contrastWarnings(resolved[mode]);
  const validName = normalizeThemeName(name);

  // Opened halfway down the page: its title goes to the top (it was left cut off), smoothly unless motion is reduced.
  useLayoutEffect(() => {
    editor.current?.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    return () => previewTheme(null);
  }, []);
  useLayoutEffect(() => { previewTheme(draft, mode); }, [draft, mode]);

  function change(token: Token, color?: string) {
    setDraft(prev => {
      const overrides = { ...prev[mode] };
      if (color === undefined) delete overrides[token];
      else overrides[token] = color;
      return { ...prev, [mode]: overrides };
    });
  }
  function save() {
    if (!validName) return;
    try {
      setDesktop({ colorTheme: saveCustomTheme({ ...draft, id: initial.id, name: validName }) });
      close();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }
  return <section className="theme-section theme-editor" ref={editor}>
    <h3>{t('theme.editTitle')}</h3>
    <label>{t('theme.name')}
      <input type="text" value={name} onChange={event => setName(event.currentTarget.value)} spellCheck={false}
        aria-invalid={!validName || undefined} />
    </label>
    <label>{t('theme.base')}
      <select className="picker" value={draft.base} onChange={event => {
        const base = event.currentTarget.value;
        if (isPreset(base)) setDraft(prev => ({ ...prev, base }));
      }}>
        {presetIds.map(id => <option key={id} value={id}>{t(presetLabel(id))}</option>)}
      </select>
    </label>
    <div className="segmented theme-editor-modes">
      {modes.map(item => <button type="button" key={item} aria-pressed={item === mode}
        className={item === mode ? 'selected' : undefined} onClick={() => setMode(item)}>{t(item === 'light' ? 'theme.light' : 'theme.dark')}</button>)}
    </div>
    <div className="theme-color-groups">
      {groups.map(group => {
        const count = tokenGroups[group].filter(token => Object.hasOwn(draft[mode], token)).length;
        return <details key={group} open={group === 'base' || undefined}>
          <summary>{t(groupLabel(group))}<span>{t('theme.changed', { count })}</span></summary>
          {tokenGroups[group].map(token => <ColorRow key={mode + ':' + token} token={token}
            color={resolved[mode][token]} overridden={Object.hasOwn(draft[mode], token)}
            change={color => change(token, color)} />)}
        </details>;
      })}
    </div>
    {warnings.length > 0 && <section className="theme-contrast">
      <h4>{t('theme.lowContrast')}</h4>
      <ul>{warnings.map(({ fg, bg, ratio, min }) => <li key={fg + '/' + bg}>
        {t('theme.contrastRatio', { fg: t(tokenLabel(fg)), bg: t(tokenLabel(bg)), ratio: ratio.toFixed(1), min })}
      </li>)}</ul>
    </section>}
    <Sample />
    {error && <p role="alert">{error}</p>}
    <div className="theme-buttons">
      <button type="button" className="pref-action" onClick={close}>{t('theme.cancel')}</button>
      <button type="button" className="pref-action primary" disabled={!validName} onClick={save}>{t('theme.save')}</button>
    </div>
  </section>;
}
