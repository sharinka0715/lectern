import assert from 'node:assert/strict';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { desktopPreferencesKey, desktopState, loadDesktopState, setDesktop } from '../src/renderer/desktop-state';
import { checkedFontChoice, type FontChoice } from '../src/shared/theme/fonts';
import { checkSavedFonts, fontGroups, fontTraits, installedFamilies, missingFonts } from '../src/renderer/theme/local-fonts';
import { isAppUrl, rendererPermission } from '../src/main/renderer-permissions';

const installed = ['Fira Code', 'Fira Sans', 'Noto Sans CJK SC'];
const load = (saved: object) => loadDesktopState({ getItem: () => JSON.stringify(saved) });
const choice = ({ fontSource, customUiFont, customMonoFont }: FontChoice): FontChoice => ({ fontSource, customUiFont, customMonoFont });
/** What a saved preference becomes once checked against the installed families at start. */
const started = (saved: object) => checkedFontChoice(load(saved), installed);

test('preferences from before 0.4.0: typed names installed become Custom, names not installed Default, no names keep the choice', () => {
  // Read at once: a typed name makes it Custom until the installed families are known.
  assert.deepEqual(choice(load({ fontSource: 'system', uiFont: 'fira sans', monoFont: '' })),
    { fontSource: 'custom', customUiFont: 'fira sans', customMonoFont: '' });
  // Installed: Custom with those families, in their installed spelling.
  assert.deepEqual(started({ fontSource: 'system', uiFont: 'fira sans', monoFont: '' }),
    { choice: { fontSource: 'custom', customUiFont: 'Fira Sans', customMonoFont: '' }, missing: [] });
  assert.deepEqual(started({ uiFont: 'Noto Sans CJK SC', monoFont: 'Fira Code' }).choice,
    { fontSource: 'custom', customUiFont: 'Noto Sans CJK SC', customMonoFont: 'Fira Code' });
  // Not installed: Default, and Settings says which.
  assert.deepEqual(started({ fontSource: 'system', uiFont: 'Nonexistent Font 123', monoFont: '' }), {
    choice: { fontSource: 'lectern', customUiFont: '', customMonoFont: '' },
    missing: [{ slot: 'customUiFont', name: 'Nonexistent Font 123' }],
  });
  assert.deepEqual(started({ fontSource: 'lectern', uiFont: 'Gone', monoFont: 'Gone Mono' }).choice,
    { fontSource: 'lectern', customUiFont: '', customMonoFont: '' });
  // One of each: Custom with the installed one; the other slot takes the default.
  assert.deepEqual(started({ fontSource: 'lectern', uiFont: 'Fira Sans', monoFont: 'Gone Mono' }), {
    choice: { fontSource: 'custom', customUiFont: 'Fira Sans', customMonoFont: '' },
    missing: [{ slot: 'customMonoFont', name: 'Gone Mono' }],
  });
  // No names (or names no font can have): the choice stays as it was.
  for (const fontSource of ['lectern', 'system'] as const) {
    for (const saved of [{ fontSource }, { fontSource, uiFont: '', monoFont: '' }, { fontSource, uiFont: 'Font"', monoFont: 7 }])
      assert.deepEqual(started(saved), { choice: { fontSource, customUiFont: '', customMonoFont: '' }, missing: [] });
  }
  // Once saved by 0.4.0, the old fields are ignored (setDesktop writes only the new ones).
  assert.deepEqual(choice(load({ fontSource: 'lectern', customUiFont: 'Fira Sans', uiFont: 'Old' })),
    { fontSource: 'lectern', customUiFont: 'Fira Sans', customMonoFont: '' });
  assert.deepEqual(choice(load({ fontSource: 'custom' })), { fontSource: 'custom', customUiFont: '', customMonoFont: '' });
});

test('at start a custom family no longer installed falls back to the default for its slot, never kept by name', () => {
  assert.deepEqual(checkedFontChoice({ fontSource: 'custom', customUiFont: 'Fira Sans', customMonoFont: 'Gone Mono' }, installed), {
    choice: { fontSource: 'custom', customUiFont: 'Fira Sans', customMonoFont: '' },
    missing: [{ slot: 'customMonoFont', name: 'Gone Mono' }],
  });
  // Neither left: Default.
  assert.deepEqual(checkedFontChoice({ fontSource: 'custom', customUiFont: 'Gone', customMonoFont: '' }, installed).choice,
    { fontSource: 'lectern', customUiFont: '', customMonoFont: '' });
  // Kept for switching back while another choice is made: dropped too, without a notice (nothing on screen changes).
  assert.deepEqual(checkedFontChoice({ fontSource: 'system', customUiFont: 'Gone', customMonoFont: 'Fira Code' }, installed),
    { choice: { fontSource: 'system', customUiFont: '', customMonoFont: 'Fira Code' }, missing: [] });
  // Custom with nothing picked yet stays Custom.
  assert.deepEqual(checkedFontChoice({ fontSource: 'custom', customUiFont: '', customMonoFont: '' }, installed).choice.fontSource, 'custom');
});

function fakeWindow(t: TestContext, queryLocalFonts?: () => Promise<{ family: string }[]>) {
  const rows = new Map<string, string>(), diagnostics: string[] = [];
  const localStorage = { getItem: (key: string) => rows.get(key) ?? null, setItem: (key: string, value: string) => { rows.set(key, value); } };
  const globals = {
    localStorage, document: { visibilityState: 'visible' },
    window: { localStorage, queryLocalFonts, desktop: { reportRendererDiagnostic: async ({ message }: { message: string }) => { diagnostics.push(message); } } },
  };
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : Reflect.deleteProperty(globalThis, name));
  }
  return { diagnostics, saved: () => JSON.parse(rows.get(desktopPreferencesKey) ?? '{}') };
}

test('the check at start keeps the names when the installed fonts cannot be read', async t => {
  const { diagnostics } = fakeWindow(t, async () => { throw new DOMException('Permission not granted.', 'NotAllowedError'); });
  setDesktop({ fontSource: 'custom', customUiFont: 'Gone', customMonoFont: 'Fira Code' });
  await checkSavedFonts();
  assert.deepEqual(choice(desktopState()), { fontSource: 'custom', customUiFont: 'Gone', customMonoFont: 'Fira Code' });
  assert.deepEqual([missingFonts(), diagnostics], [[], ['installed fonts unavailable']]);
});

test('the check at start reads the installed families once each, drops the missing font and says so', async t => {
  const faces = ['Fira Sans', 'Fira Code', 'Fira Sans', 'fira code', 'Bad"Name', ' Padded', 'Noto Sans CJK SC'].map(family => ({ family }));
  const { saved } = fakeWindow(t, async () => faces);
  setDesktop({ fontSource: 'custom', customUiFont: 'Fira Sans', customMonoFont: 'Gone Mono' });
  await checkSavedFonts();
  assert.deepEqual(choice(desktopState()), { fontSource: 'custom', customUiFont: 'Fira Sans', customMonoFont: '' });
  assert.deepEqual(choice(saved()), choice(desktopState()));
  assert.deepEqual(missingFonts(), [{ slot: 'customMonoFont', name: 'Gone Mono' }]);
  // One entry per family (CSS matches names in any case), only names Settings can keep, sorted.
  assert.deepEqual(await installedFamilies(), ['Fira Code', 'Fira Sans', 'Noto Sans CJK SC']);
});

/** A canvas context drawing each character in the first family of the font that has it, as the table gives its advance; a
 * font it cannot parse leaves the previous one, as canvas does. */
function fakeContext(widths: Record<string, Record<string, number>>) {
  let font = '10px sans-serif';
  const fallbacks: Record<string, Record<string, number>> = { serif: { i: 9, m: 31, 永: 40 }, monospace: { 永: 40 } };
  const advance = (glyph: string) => {
    const families = font.replace(/^\d+px /, '').split(', ').map(name => name.replace(/"/g, ''));
    for (const family of families) {
      const table = widths[family] ?? fallbacks[family];
      if (table && glyph in table) return table[glyph];
      if (family in fallbacks) return family === 'monospace' ? 24 : 20;
    }
    return 20;
  };
  return {
    get font() { return font; },
    set font(value: string) { if (!value.includes('Unparsable')) font = value; },
    measureText: (text: string) => ({ width: [...text].reduce((sum, glyph) => sum + advance(glyph), 0) }) as TextMetrics,
  };
}

test('a family is drawn when it changes how text measures, and monospaced when every sample glyph has the same advance', () => {
  const mono = Object.fromEntries([...'iIl1mMwW0._ OWl'].map(glyph => [glyph, 24.08]));
  const context = fakeContext({ 'Mono A': mono, 'Proportional B': { ...mono, i: 11.1, m: 35 }, 'Han C': { 永: 38, 和: 38 }, 'Unparsable Mono': mono });
  assert.deepEqual(fontTraits(context, 'Mono A'), { drawn: true, mono: true });
  assert.deepEqual(fontTraits(context, 'Proportional B'), { drawn: true, mono: false });
  // Only Chinese: drawn (the probe has some), its Latin from the proportional fallback.
  assert.deepEqual(fontTraits(context, 'Han C'), { drawn: true, mono: false });
  // Nothing of its own (fontconfig's empty fonts), or a name canvas can't select: left out.
  assert.deepEqual(fontTraits(context, 'Empty D'), { drawn: false, mono: false });
  assert.deepEqual(fontTraits(context, 'Unparsable Mono'), { drawn: false, mono: false });
});

test('the pickers search by name in any case; the monospace one lists the monospaced families first', () => {
  const fonts = [{ family: 'DejaVu Sans', mono: false }, { family: 'DejaVu Sans Mono', mono: true }, { family: 'Fira Code', mono: true }];
  assert.deepEqual(fontGroups(fonts, '', false), [{ fonts }]);
  assert.deepEqual(fontGroups(fonts, '', true), [{ mono: true, fonts: fonts.slice(1) }, { mono: false, fonts: fonts.slice(0, 1) }]);
  assert.deepEqual(fontGroups(fonts, ' dejavu ', true), [{ mono: true, fonts: [fonts[1]] }, { mono: false, fonts: [fonts[0]] }]);
  assert.deepEqual(fontGroups(fonts, 'CODE', true), [{ mono: true, fonts: [fonts[2]] }]);
  assert.deepEqual(fontGroups(fonts, 'nothing', false), []);
});

test('the renderer gets one permission, local-fonts, and only for the main window\'s own page', () => {
  const rendererDir = path.resolve('/app/dist/renderer'), page = pathToFileURL(path.join(rendererDir, 'index.html')).href;
  const ask = (permission: string, more: { mainWindow?: boolean; mainFrame?: boolean; url?: string } = {}, devUrl?: string) =>
    rendererPermission({ permission, mainWindow: true, mainFrame: true, url: page, ...more }, rendererDir, devUrl);
  assert.equal(ask('local-fonts'), true);
  for (const permission of ['notifications', 'media', 'clipboard-read', 'geolocation', 'fileSystem', 'openExternal'])
    assert.equal(ask(permission), false, permission);
  // The pet window, a frame inside the page, or a page from elsewhere.
  assert.equal(ask('local-fonts', { mainWindow: false }), false);
  assert.equal(ask('local-fonts', { mainFrame: false }), false);
  for (const url of ['https://example.com/', pathToFileURL(path.resolve('/app/dist/elsewhere.html')).href, 'data:text/html,x', ''])
    assert.equal(ask('local-fonts', { url }), false, url);
  // Development: the dev server's own origin.
  assert.equal(ask('local-fonts', { url: 'http://localhost:5173/' }, 'http://localhost:5173'), true);
  assert.equal(ask('local-fonts', { url: 'http://localhost:5174/' }, 'http://localhost:5173'), false);
  // The same test lets the renderer load its own files only (web requests).
  assert.equal(isAppUrl(pathToFileURL(path.join(rendererDir, 'assets/app.js')).href, rendererDir), true);
  assert.equal(isAppUrl('ws://localhost:5173/hmr', rendererDir, 'http://localhost:5173'), true);
  assert.equal(isAppUrl('file:///etc/passwd', rendererDir), false);
});
