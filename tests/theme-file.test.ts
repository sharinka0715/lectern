import assert from 'node:assert/strict';
import test from 'node:test';
import { parseThemeFile, serializeThemeFile, themeFilename, validateThemeFile } from '../src/shared/theme/theme-file';

const minimal = { lecternTheme: 1, name: '  我的主题  ', base: 'classic' };
const parse = (fields: Record<string, unknown>) => parseThemeFile(JSON.stringify({ ...minimal, ...fields }));
const firstError = (result: ReturnType<typeof parse>) => {
  assert.equal(result.ok, false);
  if (!result.ok) return result.errors[0];
};

test('minimal files trim names, default both palettes and ignore extra top-level fields', () => {
  assert.deepEqual(parse({ fonts: { ui: 'ignored' } }), {
    ok: true, theme: { name: '我的主题', base: 'classic', light: {}, dark: {} }, warnings: [],
  });
  assert.equal(parse({ name: '🎨'.repeat(40) }).ok, true);
  for (const base of ['paper', 'classic', 'bamboo', 'sky']) assert.equal(parse({ base }).ok, true);
  assert.equal(themeFilename('a/\\:*?"<>|\x1f\x80b'), 'a-----------b.lectern-theme.json');
});

test('legacy bases migrate silently and export only explicit colors', () => {
  const result = validateThemeFile({ lecternTheme: 1, name: 'x', base: 'lagoon' });
  assert.deepEqual(result, { ok: true, theme: { name: 'x', base: 'sky', light: {}, dark: {} }, warnings: [] });
  assert.ok(result.ok);
  const theme = { ...result.theme, light: { accent: '#aa3366' } };
  assert.deepEqual(JSON.parse(serializeThemeFile(theme)), { lecternTheme: 1, ...theme });
});

test('file validation reports size in UTF-8 bytes, shape, version, name, base and value errors', () => {
  for (const input of ['{', '[]', 'null', '1']) assert.equal(firstError(parseThemeFile(input))?.key, 'theme.errorNotJson');
  assert.equal(firstError(parseThemeFile('中'.repeat(21846)))?.key, 'theme.errorTooLarge');
  assert.equal(firstError(parse({ lecternTheme: '1' }))?.key, 'theme.errorVersion');
  for (const name of [42, ' ', 'hi\n', 'a\x85b', '🎨'.repeat(41)]) assert.equal(firstError(parse({ name }))?.key, 'theme.errorName');
  assert.equal(firstError(parse({ base: 'other' }))?.key, 'theme.errorBase');
  for (const light of [null, '', []]) assert.equal(firstError(parse({ light }))?.key, 'theme.errorNotJson');
  assert.deepEqual(firstError(parse({ dark: { accent: '🎨'.repeat(50) } })), {
    key: 'theme.errorColor', params: { mode: 'dark', token: 'accent', value: '🎨'.repeat(40) },
  });
});

test('rejects malformed or unsafe color values and allows alpha on exactly two tokens', () => {
  for (const accent of ['red', '#12', 'url(x)', 'var(--x)', '#fff;}body{color:red', 'expression(1)', null, 36,
    'rgb(256 5 1)', 'rgb(5.5 5 1)', 'rgb(1, 2 3)', 'rgba(1 2 3 / 40%)', 'hsl(60 101% 20%)', 'oklch(.5, .2, 40)', 'oklch(2 0 0)']) {
    assert.equal(firstError(parse({ light: { accent } }))?.key, 'theme.errorColor', JSON.stringify(accent));
  }
  assert.equal(parse({ light: { 'rail-field': '#ffeedd44', backdrop: '#ffeedd44' } }).ok, true);
  for (const token of ['accent', 'shadow', 'ansi-1']) {
    assert.equal(firstError(parse({ light: { [token]: '#ffeeddff' } }))?.key, 'theme.errorColor');
  }
});

test('normalizes color functions and warns about unknown tokens without keeping them', () => {
  const result = parse({ light: {
    accent: ' RGB(170, 51, 102) ', action: 'rgb(255 0 0)', live: 'HSL(120 100% 50%)',
    signal: 'hsl(-120, 100%, 50%)', text: 'oklch(50% 0 0)', rail: '#AbC',
    'rail-field': '#001122FF', 'obsolete-color': 'ignored',
  }, dark: { 'ansi-0': '#123456' } });
  assert.ok(result.ok);
  assert.deepEqual(result.theme.light, {
    accent: '#aa3366', action: '#ff0000', live: '#00ff00', signal: '#0000ff', text: '#636363', rail: '#aabbcc', 'rail-field': '#001122ff',
  });
  assert.deepEqual(result.warnings, [{ key: 'theme.warnUnknownToken', params: { token: 'obsolete-color' } }]);
  const text = serializeThemeFile(result.theme);
  assert.ok(text.endsWith('\n'));
  assert.deepEqual(Object.keys(JSON.parse(text)), ['lecternTheme', 'name', 'base', 'light', 'dark']);
  assert.deepEqual(Object.keys(JSON.parse(text).light), Object.keys(result.theme.light).sort());
  assert.deepEqual(parseThemeFile(text), { ok: true, theme: result.theme, warnings: [] });
});
