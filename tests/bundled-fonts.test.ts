import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import test from 'node:test';
import { DEFAULT_FONT_MONO, DEFAULT_FONT_SANS, fontSources, fontStacks, normalizeFontSource, SYSTEM_FONT_MONO, SYSTEM_FONT_SANS, terminalFontName,
  type FontSource } from '../src/shared/theme/fonts';
import { loadDesktopState } from '../src/renderer/desktop-state';
import { setLocale, t } from '../src/shared/i18n';

const fonts = new URL('../src/renderer/fonts/', import.meta.url);
const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), 'utf8');

test("Lectern's fonts by default, the system's alone, or custom families before Lectern's", () => {
  const stacks = (fontSource: FontSource, customUiFont = '', customMonoFont = '') => fontStacks({ fontSource, customUiFont, customMonoFont });
  assert.deepEqual(stacks('lectern'), { sans: DEFAULT_FONT_SANS, mono: DEFAULT_FONT_MONO });
  assert.ok(DEFAULT_FONT_SANS.startsWith('"Lectern Sans", "Lectern Sans SC", -apple-system'));
  assert.ok(DEFAULT_FONT_MONO.startsWith('"Lectern Mono", "Lectern Sans SC", ui-monospace'));
  assert.deepEqual(stacks('system'), { sans: SYSTEM_FONT_SANS, mono: SYSTEM_FONT_MONO });
  assert.doesNotMatch(SYSTEM_FONT_SANS + SYSTEM_FONT_MONO, /Lectern/);
  assert.deepEqual(stacks('custom', 'LXGW WenKai', 'Fira Code'),
    { sans: `"LXGW WenKai", ${DEFAULT_FONT_SANS}`, mono: `"Fira Code", ${DEFAULT_FONT_MONO}` });
  // An empty custom slot is the default's; the kept custom families count only under Custom.
  assert.deepEqual(stacks('custom', '', 'Fira Code'), { sans: DEFAULT_FONT_SANS, mono: `"Fira Code", ${DEFAULT_FONT_MONO}` });
  assert.deepEqual(stacks('lectern', 'LXGW WenKai', 'Fira Code'), stacks('lectern'));
  assert.deepEqual(stacks('system', 'LXGW WenKai', 'Fira Code'), stacks('system'));
  // The terminal keeps its own stack: never Lectern's fonts, the custom monospace family only under Custom.
  const terminal = (fontSource: FontSource) => terminalFontName({ fontSource, customUiFont: 'A', customMonoFont: 'Fira Code' });
  assert.deepEqual(fontSources.map(terminal), ['', '', 'Fira Code']);
  assert.match(read('../src/renderer/TerminalViewport.tsx'), /fontFamily\(terminalFontName\(desktopState\(\)\)\)/);
  // Saved preferences: Lectern's unless another choice was made; older ones have no field.
  assert.deepEqual(['system', 'custom', 'lectern', undefined, 'System', 7].map(normalizeFontSource),
    ['system', 'custom', 'lectern', 'lectern', 'lectern', 'lectern']);
  const load = (values: unknown) => loadDesktopState({ getItem: () => JSON.stringify(values) });
  assert.equal(load({}).fontSource, 'lectern');
  assert.equal(load({ fontSource: 'system', customUiFont: 'Font A' }).fontSource, 'system');
  assert.equal(load({ fontSource: 'comic' }).fontSource, 'lectern');
});

test('every font face loads a vendored file from the app, each with its licence, before the stylesheet', () => {
  const css = read('../src/renderer/fonts/fonts.css');
  const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, body]) => ({
    family: /font-family:\s*"([^"]+)"/.exec(body)![1], url: /url\("\.\/([^"]+)"\)/.exec(body)![1], style: /font-style:\s*(\w+)/.exec(body)![1],
    weight: /font-weight:\s*([\d ]+);/.exec(body)![1] }));
  assert.deepEqual(faces.map(face => `${face.family} ${face.style} ${face.weight}`), ['Lectern Sans normal 100 900', 'Lectern Sans italic 100 900',
    'Lectern Sans SC normal 100 449', 'Lectern Sans SC normal 450 549', 'Lectern Sans SC normal 550 900', 'Lectern Mono normal 100 800', 'Lectern Mono italic 100 800']);
  // Chinese: HarmonyOS Sans SC's regular, medium and semibold, as PingFang SC has them; the interface's 560 and 650 take semibold.
  assert.deepEqual(faces.filter(face => face.family === 'Lectern Sans SC').map(face => face.url), ['Regular', 'Medium', 'Semibold']
    .map(weight => `harmonyos-sans/HarmonyOS_SansSC_${weight}.ttf`));
  for (const face of faces) {
    const file = new URL(face.url, fonts);
    assert.ok(existsSync(file) && statSync(file).size > 100_000, face.url);
    const header = readFileSync(file).subarray(0, 4);
    assert.ok(header.toString('latin1') === 'wOF2' || header.equals(Buffer.from([0, 1, 0, 0])), `${face.url} is WOFF2 or TrueType`);
  }
  assert.doesNotMatch(css, /https?:|local\(/, 'nothing from the network or the computer');
  for (const folder of readdirSync(fonts, { withFileTypes: true }).filter(entry => entry.isDirectory())) {
    const licence = readdirSync(new URL(`${folder.name}/`, fonts)).find(name => /^(LICENSE|OFL)\.txt$/.test(name));
    assert.ok(licence, `${folder.name} has its licence`);
    // Inter and JetBrains Mono: the SIL Open Font License; HarmonyOS Sans: Huawei's, which allows bundling unmodified copies.
    assert.match(readFileSync(new URL(`${folder.name}/${licence}`, fonts), "utf8").replace(/\s+/g, " "), folder.name === 'harmonyos-sans'
      ? /embed, bundle, redistribute and\/or sell unmodified copies of HarmonyOS Sans Fonts with any software/ : /SIL Open Font License, Version 1\.1/);
  }
  // HarmonyOS Sans's licence asks for a notice in the software: the font setting names it, in both languages.
  setLocale('en');
  try { assert.match(t('theme.fontSourceHelp'), /HarmonyOS Sans/); } finally { setLocale('zh-CN'); }
  assert.match(t('theme.fontSourceHelp'), /HarmonyOS Sans/);
  const main = read('../src/renderer/main.tsx');
  assert.ok(main.indexOf('import "./fonts/fonts.css";') >= 0 && main.indexOf('import "./fonts/fonts.css";') < main.indexOf('import "./styles.css";'));
  // The packaged renderer serves them itself.
  assert.match(read('../index.html'), /font-src 'self'/);
  const build = JSON.parse(read('../package.json')).build;
  assert.ok((build.files as string[]).includes('dist/**/*'));
  // The licences go into every package too (resources/fonts/<family>/).
  assert.deepEqual(build.extraResources.find((entry: { from: string }) => entry.from === 'src/renderer/fonts/'),
    { from: 'src/renderer/fonts/', to: 'fonts/', filter: ['*/*.txt'] });
});
