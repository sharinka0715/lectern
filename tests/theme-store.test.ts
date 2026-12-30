import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { desktopPreferencesKey, desktopState, loadDesktopState, setDesktop } from '../src/renderer/desktop-state';
import { deleteCustomTheme, installThemeRuntime, previewTheme, resolvedCurrent, saveCustomTheme, themeChangeEvent, themesKey, ThemeStoreError } from '../src/renderer/theme/runtime';
import { presetSidebarStyle } from '../src/shared/theme/presets';
import { presetDefinition } from '../src/shared/theme/resolve';
import { DEFAULT_FONT_MONO, SYSTEM_FONT_MONO, SYSTEM_FONT_SANS } from '../src/shared/theme/fonts';
import type { WindowColors } from '../src/shared/types';

function fakeStorage(t: TestContext) {
  const rows = new Map<string, string>();
  const store = { getItem: (key: string) => rows.get(key) ?? null, setItem: (key: string, value: string) => { rows.set(key, value); } };
  const diagnostics: string[] = [], windowColors: WindowColors[] = [];
  const win = Object.assign(new EventTarget(), { localStorage: store, desktop: {
    reportRendererDiagnostic: async ({ message }: { message: string }) => { diagnostics.push(message); },
    setWindowColors: async (colors: WindowColors) => { windowColors.push(colors); },
  } });
  const dataset: Record<string, string> = {};
  const properties = new Map<string, string>();
  const rootStyle = { setProperty: (name: string, value: string) => { properties.set(name, value); },
    removeProperty: (name: string) => { properties.delete(name); }, getPropertyValue: (name: string) => properties.get(name) ?? '' };
  let style: { id: string; textContent: string; remove(): void } | undefined;
  const doc = {
    documentElement: { dataset, style: rootStyle },
    getElementById: (id: string) => style?.id === id ? style : undefined,
    createElement: () => ({ id: '', textContent: '', remove: () => { style = undefined; } }),
    head: { append: (el: typeof style) => { style = el; } },
  };
  const globals = { localStorage: store, window: win, document: doc };
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  return { store, diagnostics, dataset, properties, windowColors, win, style: () => style,
    themes: () => JSON.parse(store.getItem(themesKey) ?? '{"themes":[]}').themes };
}

const custom = { ...presetDefinition('sky'), name: 'Custom' };

test('sidebar styles are assigned to all four presets', () => {
  assert.deepEqual(presetSidebarStyle, { paper: 'card', classic: 'flat', bamboo: 'card', sky: 'flat' });
});

test('custom theme storage validates each row, normalizes colors and updates a theme by id', t => {
  const { store, diagnostics, themes } = fakeStorage(t);
  const valid = { ...custom, id: 'custom-00000001', light: { accent: 'RGB(1 2 3)' }, updatedAt: 123 };
  store.setItem(themesKey, JSON.stringify({ version: 1, themes: [
    valid, { ...valid, id: 'custom-BAD00000' }, { ...valid, id: 'custom-00000002', light: { text: 'red' } }, null, valid,
  ] }));
  const id = saveCustomTheme(custom);
  assert.match(id, /^custom-[0-9a-f]{8}$/);
  assert.notEqual(id, valid.id);
  assert.equal(JSON.parse(store.getItem(themesKey)!).version, 1);
  assert.equal(themes().length, 2);
  assert.deepEqual(themes()[0], { ...valid, light: { accent: '#010203' } });
  assert.deepEqual(diagnostics, Array(4).fill('theme store dropped entry'));
  assert.equal(saveCustomTheme({ ...custom, id, name: 'Renamed' }), id);
  assert.equal(themes().length, 2);
  assert.equal(themes()[1].name, 'Renamed');
  assert.ok(Number.isFinite(themes()[1].updatedAt));
});

test('the 30-theme limit allows updating and deleting the selected theme selects paper', t => {
  const { store, themes } = fakeStorage(t);
  for (let i = 0; i < 30; i++) saveCustomTheme({ ...custom, name: String(i) });
  assert.throws(() => saveCustomTheme(custom), error => error instanceof ThemeStoreError && error.issue.key === 'theme.errorLimit');
  const { id } = themes()[0];
  assert.equal(saveCustomTheme({ ...custom, id }), id);
  setDesktop({ colorTheme: id });
  deleteCustomTheme(id);
  assert.equal(themes().length, 29);
  assert.equal(desktopState().colorTheme, 'paper');
  assert.equal(JSON.parse(store.getItem(desktopPreferencesKey)!).colorTheme, 'paper');
});

test('invalid theme and font preferences fall back independently', () => {
  const read = (values: unknown) => loadDesktopState({ getItem: () => JSON.stringify(values) });
  for (const colorTheme of [undefined, 17, 'custom-1', 'custom-001122AA', ' unknown', 'paper\n']) {
    assert.equal(read({ colorTheme }).colorTheme, 'paper');
  }
  for (const colorTheme of ['paper', 'classic', 'bamboo', 'sky', 'custom-0123abcd']) {
    assert.equal(read({ colorTheme }).colorTheme, colorTheme);
  }
  assert.equal(read({ colorTheme: 'lagoon' }).colorTheme, 'sky');
  const valid = read({ fontSource: 'custom', customUiFont: '  中文字体 2 ', customMonoFont: 'Font_2-Name.' });
  assert.deepEqual([valid.customUiFont, valid.customMonoFont], ['中文字体 2', 'Font_2-Name.']);
  // Installed families' names: any punctuation or space but a quote or backslash, which CSS would need escaped.
  for (const font of ['M+ 1p', 'ＭＳ ゴシック', "Font (Bold) & Co's", 'A'.repeat(100)])
    assert.equal(read({ fontSource: 'custom', customUiFont: font }).customUiFont, font);
  for (const font of [null, '-Font', '.SF NS', 'Font"', 'Back\\slash', '😀', 'Font\nOther', 'Font\u200bZero', 'A'.repeat(101)]) {
    const invalid = read({ fontSource: 'custom', customUiFont: font, customMonoFont: font });
    assert.deepEqual([invalid.customUiFont, invalid.customMonoFont], ['', ''], String(font));
  }
});

test('runtime repairs a missing selection, responds to storage and keeps previews out of window color IPC', async t => {
  const { store, diagnostics, dataset, properties, win, windowColors, style } = fakeStorage(t);
  setDesktop({ colorTheme: 'custom-12345678' });
  const dispose = installThemeRuntime();
  try {
    // Lectern's fonts are the stylesheet's; the system's, or a named font, go on the root before the first render.
    assert.deepEqual([dataset.fonts, properties.size], ['lectern', 0]);
    setDesktop({ fontSource: 'system', customMonoFont: 'Fira Code' });
    assert.deepEqual([dataset.fonts, properties.get('--font-sans'), properties.get('--font-mono')],
      ['system', SYSTEM_FONT_SANS, SYSTEM_FONT_MONO]);
    setDesktop({ fontSource: 'custom' });
    assert.deepEqual([dataset.fonts, properties.has('--font-sans'), properties.get('--font-mono')],
      ['custom', false, `"Fira Code", ${DEFAULT_FONT_MONO}`]);
    setDesktop({ fontSource: 'lectern' });
    assert.deepEqual([dataset.fonts, properties.size], ['lectern', 0]);
    setDesktop({ customMonoFont: '' });
    assert.equal(dataset.colorTheme, 'paper');
    assert.equal(dataset.sidebarStyle, 'card');
    assert.equal(desktopState().colorTheme, 'paper');
    assert.equal(style(), undefined);
    assert.deepEqual(diagnostics, ['theme fallback']);
    let changes = 0;
    win.addEventListener(themeChangeEvent, () => changes++);
    const before = desktopState();
    const notify = (oldValue: string, next: object) => {
      const newValue = JSON.stringify(next);
      store.setItem(desktopPreferencesKey, newValue);
      win.dispatchEvent(Object.assign(new Event('storage'), { key: desktopPreferencesKey, oldValue, newValue }));
      return newValue;
    };
    const saved = store.getItem(desktopPreferencesKey)!;
    const changedTabs = notify(saved, { ...JSON.parse(saved), tabs: { primary: [], secondary: [] }, sidebarOpen: !before.sidebarOpen });
    assert.equal(desktopState(), before, 'a remote window layout does not redraw this one');
    notify(changedTabs, { colorTheme: 'lagoon' });
    assert.equal(dataset.colorTheme, 'sky');
    assert.equal(dataset.sidebarStyle, 'flat');
    assert.match(style()!.textContent, /--page-surface:light-dark\(#ffffff,#1a1d23\)/);
    previewTheme({ ...presetDefinition('paper'), light: { accent: '#aa3366', 'ansi-1': '#123456' } }, 'light');
    assert.equal(dataset.colorTheme, 'sky');
    assert.equal(dataset.sidebarStyle, 'card');
    assert.equal(dataset.themePreview, 'light');
    assert.equal(resolvedCurrent().light['ansi-1'], '#123456');
    assert.match(style()!.textContent, /--accent:light-dark\(#aa3366,/);
    await delay(325);
    assert.equal(windowColors.length, 0);
    previewTheme(null);
    assert.equal(dataset.themePreview, undefined);
    assert.equal(dataset.sidebarStyle, 'flat');
    assert.equal(resolvedCurrent().light.accent, '#215ae8');
    assert.equal(changes, 3);
    await delay(325);
    assert.deepEqual(windowColors, [{
      light: { background: '#ffffff', caption: '#dde7f6', symbol: '#1f2329' },
      dark: { background: '#1a1d23', caption: '#14171c', symbol: '#e3e6eb' },
    }]);
    const id = saveCustomTheme({ ...custom, base: 'bamboo' });
    setDesktop({ colorTheme: id });
    assert.equal(dataset.sidebarStyle, 'card');
    store.setItem(themesKey, JSON.stringify({ version: 1, themes: [{
      ...custom, id, base: 'lagoon', updatedAt: 1, light: { accent: '#123456' },
    }] }));
    win.dispatchEvent(Object.assign(new Event('storage'), { key: themesKey }));
    assert.equal(dataset.colorTheme, id);
    assert.equal(dataset.sidebarStyle, 'flat');
    assert.equal(resolvedCurrent().light.accent, '#123456');
    assert.equal(resolvedCurrent().light['rail-selected'], '#f8fbfe');
    assert.deepEqual(diagnostics, ['theme fallback']);
  } finally { dispose(); }
});
