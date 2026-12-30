import { useMemo, useSyncExternalStore } from 'react';
import { t } from '../../shared/i18n';
import { isCustomThemeId, isPreset, PAPER_CAPTIONS, presetIds, presetLabel, presetSidebarStyle } from '../../shared/theme/presets';
import { compileThemeCss, isPaperTheme, presetDefinition, resolveTheme, type ResolvedTheme, type ThemeDefinition } from '../../shared/theme/resolve';
import { parseThemeFile, validateThemeFile, type NamedTheme, type ThemeIssue } from '../../shared/theme/theme-file';
import { DEFAULT_FONT_MONO, DEFAULT_FONT_SANS, fontStacks } from '../../shared/theme/fonts';
import type { Mode } from '../../shared/theme/tokens';
import type { AppInfo, WindowColors } from '../../shared/types';
import { glassEnabled } from '../../shared/glass';
import { desktopPreferencesKey, desktopState, reloadDesktopThemePreferences, setDesktop, subscribeDesktop } from '../desktop-state';
import { reportActionError, reportDiagnostic } from '../diagnostics';

export const themesKey = 'lectern.themes.v1';
const themeLimit = 30;
export const themeChangeEvent = 'lectern-theme-change';
export const colorSchemeQuery = '(prefers-color-scheme: dark)';
type StoredTheme = NamedTheme & { id: string; updatedAt: number };
export type ThemeListItem = { id: string; name: string; builtin: boolean; definition: ThemeDefinition };

const builtin = presetIds.map(id => ({ id, definition: presetDefinition(id) }));
const paper = builtin[0].definition;
const storeListeners = new Set<() => void>();
const subscribeStore = (listener: () => void) => {
  storeListeners.add(listener);
  return () => { storeListeners.delete(listener); };
};
const storeChanged = () => storeListeners.forEach(listener => listener());
let storedText: string | null | undefined;
let storedThemes: StoredTheme[] = [];

function readStoredThemes(): StoredTheme[] {
  let text: string | null = null;
  try { text = localStorage.getItem(themesKey); } catch { /* Use built-ins without storage. */ }
  if (text === storedText) return storedThemes;
  storedText = text;
  storedThemes = [];
  if (text === null) return storedThemes;
  try {
    const value = JSON.parse(text);
    if (value?.version !== 1 || !Array.isArray(value.themes)) throw new Error('Invalid theme store');
    const ids = new Set<string>();
    for (const [index, entry] of value.themes.entries()) {
      const id: unknown = entry?.id, updatedAt: unknown = entry?.updatedAt;
      let parsed: ReturnType<typeof parseThemeFile> | undefined;
      try { parsed = parseThemeFile(JSON.stringify({ ...entry, lecternTheme: 1 })); } catch { /* Drop this entry below. */ }
      if (storedThemes.length >= themeLimit || !isCustomThemeId(id) || ids.has(id)
          || typeof updatedAt !== 'number' || !Number.isFinite(updatedAt) || updatedAt < 0 || !parsed?.ok) {
        reportDiagnostic({ kind: 'action', message: 'theme store dropped entry', data: { index } });
        continue;
      }
      ids.add(id);
      storedThemes.push({ id, updatedAt, ...parsed.theme });
    }
  } catch {
    reportDiagnostic({ kind: 'action', message: 'theme store dropped entry' });
  }
  return storedThemes;
}

function writeStoredThemes(themes: StoredTheme[]) {
  const text = JSON.stringify({ version: 1, themes });
  localStorage.setItem(themesKey, text);
  storedText = text;
  storedThemes = themes;
}

export class ThemeStoreError extends Error {
  constructor(readonly issue: ThemeIssue) {
    super(t(issue.key, issue.params));
  }
}

export function saveCustomTheme(def: NamedTheme & { id?: string }): string {
  const checked = validateThemeFile({ ...def, lecternTheme: 1 });
  if (!checked.ok) throw new ThemeStoreError(checked.errors[0]);
  const themes = readStoredThemes();
  const index = themes.findIndex(theme => theme.id === def.id);
  if (index < 0 && themes.length >= themeLimit) throw new ThemeStoreError({ key: 'theme.errorLimit' });
  let id = themes[index]?.id;
  if (id === undefined) {
    do {
      const bytes = crypto.getRandomValues(new Uint8Array(4));
      id = 'custom-' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    } while (themes.some(theme => theme.id === id));
  }
  const entry = { id, ...checked.theme, updatedAt: Date.now() };
  writeStoredThemes([...themes.filter(theme => theme.id !== id), entry]);
  storeChanged();
  return id;
}

export function deleteCustomTheme(id: string) {
  const themes = readStoredThemes();
  if (!themes.some(theme => theme.id === id)) return;
  writeStoredThemes(themes.filter(theme => theme.id !== id));
  if (desktopState().colorTheme === id) setDesktop({ colorTheme: 'paper' });
  storeChanged();
}

export function useThemeList(): ThemeListItem[] {
  const themes = useSyncExternalStore(subscribeStore, readStoredThemes);
  const custom = useMemo(() => [...themes].reverse().sort((a, b) => b.updatedAt - a.updatedAt)
    .map(({ id, name, base, light, dark }) => ({ id, name, builtin: false, definition: { base, light, dark } })), [themes]);
  return [
    ...builtin.map(({ id, definition }) => ({ id, name: t(presetLabel(id)), builtin: true, definition })),
    ...custom,
  ];
}

let resolved: ResolvedTheme = resolveTheme(paper);
let preview: { def: ThemeDefinition; mode: Mode | null } | undefined;
let windowTimer: ReturnType<typeof setTimeout> | undefined;
let handledThemeId: string | undefined;

export const resolvedCurrent = () => resolved;

export function displayedMode(root = document.documentElement, prefersDark = window.matchMedia(colorSchemeQuery).matches): Mode {
  const mode = root.dataset.themePreview ?? root.dataset.theme;
  return mode === 'light' || mode === 'dark' ? mode : prefersDark ? 'dark' : 'light';
}

function windowColors(theme: ResolvedTheme): WindowColors {
  const original = isPaperTheme(theme);
  const colors = (mode: Mode) => {
    // The system's window buttons sit on the title bar, which has the side bar's colour.
    const { surface, rail, text } = theme[mode];
    return { background: surface, ...(original ? PAPER_CAPTIONS[mode] : { caption: rail, symbol: text }) };
  };
  return { light: colors('light'), dark: colors('dark') };
}

export function applyActiveTheme() {
  let id = desktopState().colorTheme;
  const custom = isPreset(id) ? undefined : readStoredThemes().find(theme => theme.id === id);
  if (!isPreset(id) && !custom) {
    reportDiagnostic({ kind: 'action', message: 'theme fallback', data: { id } });
    id = 'paper';
    handledThemeId = id;
    setDesktop({ colorTheme: id });
  }
  handledThemeId = id;
  const definition = preview?.def ?? custom ?? builtin.find(theme => theme.id === id)?.definition ?? paper;
  resolved = resolveTheme(definition);
  const css = compileThemeCss(resolved);
  const existing = document.getElementById('lectern-theme');
  if (css) {
    const element = existing ?? document.createElement('style');
    element.id = 'lectern-theme';
    if (element.textContent !== css) element.textContent = css;
    if (!existing) document.head.append(element);
  } else existing?.remove();
  const root = document.documentElement;
  if (root.dataset.colorTheme !== id) root.dataset.colorTheme = id;
  const sidebarStyle = presetSidebarStyle[definition.base];
  if (root.dataset.sidebarStyle !== sidebarStyle) root.dataset.sidebarStyle = sidebarStyle;
  if (root.dataset.themePreview !== preview?.mode) {
    if (preview?.mode) root.dataset.themePreview = preview.mode;
    else delete root.dataset.themePreview;
  }
  clearTimeout(windowTimer);
  if (!preview && window.desktop?.setWindowColors) {
    const colors = windowColors(resolved);
    windowTimer = setTimeout(() => {
      void window.desktop.setWindowColors(colors).catch(error => reportActionError(error, 'setWindowColors'));
    }, 300);
  }
  window.dispatchEvent(new Event(themeChangeEvent));
}

export function previewTheme(def: ThemeDefinition | null, mode: Mode | null = null) {
  preview = def ? { def, mode } : undefined;
  applyActiveTheme();
}

/** Settings › Appearance › Fonts on the root: the stylesheet's stacks are Lectern's fonts (fonts/fonts.css); the system's
 * fonts or custom families replace them. Before the first render, so text never shows in the other set first. */
function applyFonts() {
  const { fontSource } = desktopState(), root = document.documentElement;
  const fonts = fontStacks(desktopState());
  for (const [name, value, stylesheet] of [['--font-sans', fonts.sans, DEFAULT_FONT_SANS], ['--font-mono', fonts.mono, DEFAULT_FONT_MONO]]) {
    if (value === stylesheet) root.style.removeProperty(name);
    else if (root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value);
  }
  if (root.dataset.fonts !== fontSource) root.dataset.fonts = fontSource;
}

/** What the main process said about glass (AppInfo); undefined until it answers, so the first frame is solid. */
let glassEnvironment: Pick<AppInfo, 'gpuCompositing' | 'glass'> | undefined;

/** Settings › Appearance › Transparency on the root: styles.css turns the floating materials translucent under
 * `:root[data-glass="on"]` (unless the system reduces transparency, which the stylesheet's media query handles). */
function applyGlass() {
  const root = document.documentElement;
  if (glassEnabled(desktopState().glass, glassEnvironment)) {
    if (root.dataset.glass !== 'on') root.dataset.glass = 'on';
  } else if (root.dataset.glass !== undefined) delete root.dataset.glass;
}

/** Resolves once Lectern's fonts are ready to draw (the Chinese one is three files of about 8 MB), or after `limit` ms;
 * at once when neither stack starts with them (the system's fonts, or two custom families). The main window renders after
 * it: text appears once, in its font, instead of invisible (font-display: block) and then drawn. */
export function bundledFontsReady(limit = 1500): Promise<void> {
  const { sans, mono } = fontStacks(desktopState());
  if (sans !== DEFAULT_FONT_SANS && mono !== DEFAULT_FONT_MONO || !document.fonts) return Promise.resolve();
  // The Chinese font comes in three files (regular, medium, semibold); the others are variable.
  const loads = ['400 1em "Lectern Sans SC"', '500 1em "Lectern Sans SC"', '600 1em "Lectern Sans SC"', '1em "Lectern Sans"', '1em "Lectern Mono"']
    .map(font => document.fonts.load(font, '永A').catch(() => []));
  return Promise.race([Promise.all(loads).then(() => undefined), new Promise<void>(resolve => setTimeout(resolve, limit))]);
}

export function installThemeRuntime(): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === themesKey || event.key === null) storeChanged();
    if (event.key === desktopPreferencesKey || event.key === null) reloadDesktopThemePreferences(event);
  };
  const offDesktop = subscribeDesktop(() => {
    if (desktopState().colorTheme !== handledThemeId) applyActiveTheme();
    applyFonts();
    applyGlass();
  });
  // Messages arrive in the order the main process sent them: the answer to info() is as new as any change before it.
  const offGpu = window.desktop?.onGpuCompositing?.(gpuCompositing => {
    if (!glassEnvironment) return;
    glassEnvironment = { ...glassEnvironment, gpuCompositing };
    applyGlass();
  });
  void window.desktop?.info?.().then(({ gpuCompositing, glass }) => {
    glassEnvironment = { gpuCompositing, glass };
    applyGlass();
  }, () => {});
  const offStore = subscribeStore(applyActiveTheme);
  window.addEventListener('storage', onStorage);
  document.documentElement.dataset.theme = desktopState().theme;
  applyActiveTheme();
  applyFonts();
  return () => {
    window.removeEventListener('storage', onStorage);
    offDesktop();
    offStore();
    offGpu?.();
    clearTimeout(windowTimer);
  };
}
