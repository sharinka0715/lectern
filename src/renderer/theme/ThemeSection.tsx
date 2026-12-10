import { useEffect, useId, useMemo, useState, type MouseEvent } from 'react';
import { MoreHorizontal } from 'lucide-react';
import { t, type MessageKey } from '../../shared/i18n';
import { fontSources, fontStacks, normalizeFontName } from '../../shared/theme/fonts';
import { resolveTheme } from '../../shared/theme/resolve';
import { parseThemeFile, serializeThemeFile, type NamedTheme, type ThemeIssue } from '../../shared/theme/theme-file';
import { modes } from '../../shared/theme/tokens';
import { showContextMenu } from '../ContextMenu';
import { setDesktop, useDesktopState } from '../desktop-state';
import { fontAvailable } from './font-check';
import { deleteCustomTheme, saveCustomTheme, ThemeStoreError, useThemeList, type ThemeListItem } from './runtime';
import { ThemeEditor } from './ThemeEditor';
import './theme.css';

type Draft = NamedTheme & { id?: string };
const cutName = (name: string, count = 40) => Array.from(name).slice(0, count).join('').trimEnd();

function ThemeCard({ theme, selected, actions }: {
  theme: ThemeListItem;
  selected: boolean;
  actions(event: MouseEvent<HTMLButtonElement>): void;
}) {
  const colors = useMemo(() => resolveTheme(theme.definition), [theme.definition]);
  return <div className="theme-card">
    <button type="button" role="radio" aria-checked={selected} className="theme-card-choice"
      onClick={() => setDesktop({ colorTheme: theme.id })}>
      <span className="theme-card-preview" aria-hidden="true">
        {modes.map(mode => <span key={mode} className="theme-card-half" style={{ background: colors[mode].surface }}>
          <span className="theme-card-rail" style={{ background: colors[mode].rail }} />
          <span className="theme-card-bubble" style={{ background: colors[mode].bubble }} />
          <span className="theme-card-accent" style={{ background: colors[mode].accent }} />
          <span className="theme-card-action" style={{ background: colors[mode].action }} />
        </span>)}
      </span>
      <span className="theme-card-name" title={theme.name}>{theme.name}</span>
    </button>
    <button type="button" className="icon-button theme-card-menu" aria-label={t('theme.actions')} aria-haspopup="menu" onClick={actions}>
      <MoreHorizontal size={16} aria-hidden="true" />
    </button>
  </div>;
}

export function ThemeSection() {
  const themes = useThemeList();
  const { colorTheme } = useDesktopState();
  const [draft, setDraft] = useState<Draft>();
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<ThemeIssue | string>();
  const [importNotice, setImportNotice] = useState<{ count: number }>();
  useEffect(() => {
    if (!importNotice) return;
    const timer = setTimeout(() => setImportNotice(undefined), 8000);
    return () => clearTimeout(timer);
  }, [importNotice]);

  const duplicate = (source: ThemeListItem) =>
    setDraft({ ...source.definition, name: cutName(t('theme.copyName', { name: source.name })) });
  const edit = (source: ThemeListItem) =>
    setDraft({ ...source.definition, id: source.id, name: source.name });

  async function importTheme() {
    if (importing) return;
    setError(undefined);
    setImportNotice(undefined);
    setImporting(true);
    try {
      const text = await window.desktop.importThemeFile();
      if (text === null) return;
      const result = parseThemeFile(text);
      if (!result.ok) { setError(result.errors[0]); return; }
      const original = result.theme.name;
      let name = original, index = 2;
      const names = new Set(themes.map(theme => theme.name));
      while (names.has(name)) {
        const suffix = ' (' + index++ + ')';
        name = cutName(original, 40 - suffix.length) + suffix;
      }
      setDesktop({ colorTheme: saveCustomTheme({ ...result.theme, name }) });
      if (result.warnings.length) setImportNotice({ count: result.warnings.length });
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error))
        .replace(/^Error invoking remote method 'lectern:importThemeFile': (?:Error: )?/, '');
      setError(error instanceof ThemeStoreError ? error.issue : message);
    } finally {
      setImporting(false);
    }
  }

  if (draft) return <ThemeEditor initial={draft} close={() => setDraft(undefined)} />;
  const selected = themes.find(theme => theme.id === colorTheme) ?? themes[0];
  return <section className="theme-section">
    <h3>{t('theme.scheme')}</h3>
    <div className="theme-cards" role="radiogroup" aria-label={t('theme.scheme')}>
      {themes.map(theme => <ThemeCard key={theme.id} theme={theme} selected={selected.id === theme.id} actions={event => {
        const exportItem = {
          label: t('theme.export'),
          onSelect: () => window.desktop.exportThemeFile(theme.name, serializeThemeFile({ ...theme.definition, name: theme.name })),
        };
        showContextMenu(event, theme.builtin ? [
          { label: t('theme.duplicateEdit'), onSelect: () => duplicate(theme) }, exportItem,
        ] : [
          { label: t('theme.edit'), onSelect: () => edit(theme) },
          { label: t('theme.duplicate'), onSelect: () => duplicate(theme) },
          exportItem,
          { label: t('theme.delete'), danger: true, confirmLabel: t('theme.confirmDelete'), onSelect: () => deleteCustomTheme(theme.id) },
        ], t('theme.actions'));
      }} />)}
    </div>
    <div className="theme-buttons">
      <button type="button" className="pref-action" onClick={() => duplicate(selected)}>{t('theme.new')}</button>
      <button type="button" className="pref-action" onClick={() => void importTheme()} disabled={importing}>{t('theme.import')}</button>
    </div>
    {error && <p role="alert">{typeof error === 'string' ? error : t(error.key, error.params)}</p>}
    {importNotice && <p role="status">{t('theme.importedWarnings', importNotice)}</p>}
  </section>;
}

const fontSuggestions = {
  darwin: {
    uiFont: ['PingFang SC', 'SF Pro Text', 'Hiragino Sans GB', 'LXGW WenKai'],
    monoFont: ['SF Mono', 'Menlo', 'JetBrains Mono', 'Fira Code'],
  },
  win32: {
    uiFont: ['Microsoft YaHei UI', 'Segoe UI', 'HarmonyOS Sans SC', 'LXGW WenKai'],
    monoFont: ['Cascadia Code', 'Consolas', 'JetBrains Mono'],
  },
  linux: {
    uiFont: ['Noto Sans CJK SC', 'Source Han Sans SC', 'LXGW WenKai'],
    monoFont: ['JetBrains Mono', 'Fira Code', 'DejaVu Sans Mono', 'Noto Sans Mono'],
  },
};

const fontLabels = { uiFont: 'theme.uiFont', monoFont: 'theme.monoFont' } as const satisfies Record<string, MessageKey>;
type FontPreference = keyof typeof fontLabels;

function FontSetting({ setting, suggestions }: { setting: FontPreference; suggestions: string[] }) {
  const value = useDesktopState()[setting];
  const [text, setText] = useState(value);
  const id = useId();
  useEffect(() => { setText(value); }, [value]);
  const missing = useMemo(() => value !== '' && !fontAvailable(value), [value]);
  const invalid = !!text.trim() && !normalizeFontName(text);
  return <>
    <label className="theme-font-setting">
      {t(fontLabels[setting])}
      <input list={id} value={text} placeholder={t('theme.defaultFont')} spellCheck={false}
        aria-invalid={invalid || undefined} aria-describedby={missing ? id + '-missing' : undefined}
        onChange={event => {
          const next = event.currentTarget.value;
          setText(next);
          const font = normalizeFontName(next);
          if ((font || !next.trim()) && font !== value) setDesktop({ [setting]: font });
        }}
        onBlur={() => { if (!invalid) setText(value); }} />
    </label>
    <datalist id={id}>{suggestions.map(font => <option key={font} value={font} />)}</datalist>
    {missing && <p className="theme-font-note" id={id + '-missing'} role="status">{t('theme.missingFont')}</p>}
  </>;
}

const fontSourceNames = { lectern: 'theme.fontLectern', system: 'theme.fontSystem' } as const satisfies Record<string, MessageKey>;

/** Lectern's fonts or the system's, each card showing a sample in its own fonts. */
function FontSourceSetting() {
  const { fontSource } = useDesktopState();
  return <section className="theme-section font-section">
    <h3>{t('theme.fontSource')}</h3>
    <div className="font-cards" role="radiogroup" aria-label={t('theme.fontSource')}>
      {fontSources.map(source => <button key={source} type="button" role="radio" aria-checked={fontSource === source}
        className="font-card" data-font-source={source} onClick={() => setDesktop({ fontSource: source })}>
        <span className="font-card-sample" aria-hidden="true" style={{ fontFamily: fontStacks(source).sans }}>{t('theme.fontSample')}</span>
        <span className="font-card-name">{t(fontSourceNames[source])}</span>
      </button>)}
    </div>
    <p>{t('theme.fontSourceHelp')}</p>
  </section>;
}

export function ThemeFontSettings({ platform }: { platform: string }) {
  const suggestions = fontSuggestions[platform === 'darwin' || platform === 'win32' ? platform : 'linux'];
  return <>
    <FontSourceSetting />
    <FontSetting setting="uiFont" suggestions={suggestions.uiFont} />
    <FontSetting setting="monoFont" suggestions={suggestions.monoFont} />
  </>;
}
