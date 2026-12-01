import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHex } from '../src/shared/theme/color';
import { contrastWarnings, derivePalette } from '../src/shared/theme/derive';
import { presetBases, presetIds } from '../src/shared/theme/presets';
import { presetDefinition, resolveTheme } from '../src/shared/theme/resolve';
import { modes, type BaseToken, type CssToken, type Mode } from '../src/shared/theme/tokens';
import vectors from './fixtures/theme-presets.json';

test('built-in schemes are ordered and the reference fixture covers exactly the derived schemes', () => {
  assert.deepEqual(presetIds, ['paper', 'classic', 'bamboo', 'sky']);
  assert.deepEqual(Object.keys(vectors).sort(), presetIds.filter(id => id !== 'paper').sort());
});

test('paper retains only its existing light contrast exceptions', () => {
  const paper = resolveTheme(presetDefinition('paper'));
  assert.deepEqual(contrastWarnings(paper.dark), []);
  assert.deepEqual(contrastWarnings(paper.light).map(({ fg, bg }) => [fg, bg]), [
    ['signal', 'surface'], ['muted', 'surface-sunken'], ['rail-muted', 'rail'],
  ]);
});

for (const id of presetIds) {
  if (id === 'paper') continue;
  test(id + ' matches both reference palettes and meets all contrast rules', () => {
    const resolved = resolveTheme(presetDefinition(id));
    const expected: Record<Mode, Partial<Record<CssToken, string>>> = vectors[id];
    for (const mode of modes) {
      assert.deepEqual(Object.keys(resolved[mode]).filter(token => !['rail-field', 'shadow', 'backdrop'].includes(token)).sort(), Object.keys(expected[mode]).sort());
      for (const [token, hex] of Object.entries(expected[mode])) {
        const got = parseHex(resolved[mode][token as CssToken])!.rgb, want = parseHex(hex)!.rgb;
        assert.ok(got.every((channel, i) => Math.abs(channel - want[i]) <= 2.000001 / 255), id + '/' + mode + '/' + token);
      }
      assert.deepEqual(contrastWarnings(resolved[mode]), []);
    }
    assert.equal(resolved.light['rail-field'], id === 'sky' ? '#ffffffb3' : resolved.light['surface-raised'] + 'b3');
    assert.equal(resolved.dark['rail-field'], '#00000033');
    for (const mode of modes) {
      assert.equal(resolved[mode].shadow, resolved.light.text);
      assert.equal(resolved[mode].backdrop, resolved.light.text + '57');
    }
  });
}

test('classic and sky apply the prescribed tweaks and sky keeps the send button color', () => {
  const classic = resolveTheme(presetDefinition('classic'));
  assert.equal(classic.light['rail-selected'], '#ebebeb');
  for (const mode of modes) assert.equal(classic[mode]['rail-ice'], classic[mode].text);
  const sky = resolveTheme(presetDefinition('sky'));
  assert.equal(sky.light['rail-selected'], '#f8fbfe');
  assert.equal(sky.light.bubble, '#c2dbff');
  assert.equal(sky.dark.bubble, '#1e3769');
  for (const mode of modes) assert.equal(sky[mode].action, '#3370ff');
  assert.equal(sky.light.accent, '#215ae8');
});

test('base overrides disable only the dependent tweaks in the edited mode', () => {
  const sky = resolveTheme(presetDefinition('sky'));
  const normal = (overrides: Partial<Record<BaseToken, string>>) => derivePalette(
    { ...presetBases('sky', 'light'), ...overrides }, 'light', overrides, {}, (mode, token) => sky[mode][token],
  );
  const accent = { accent: '#aa3366' };
  const editedAccent = resolveTheme({ base: 'sky', light: accent, dark: {} });
  const normalAccent = normal(accent);
  for (const token of ['bubble', 'selection', 'selected', 'rail-ice'] as const) {
    assert.equal(editedAccent.light[token], normalAccent(token), token);
    assert.notEqual(editedAccent.light[token], sky.light[token], token);
  }
  assert.equal(editedAccent.light['rail-selected'], '#f8fbfe');
  assert.deepEqual(editedAccent.dark, sky.dark);

  const rail = { rail: '#fff0f0' };
  const editedRail = resolveTheme({ base: 'sky', light: rail, dark: {} });
  assert.equal(editedRail.light['rail-selected'], normal(rail)('rail-selected'));
  assert.notEqual(editedRail.light['rail-selected'], '#f8fbfe');
  assert.equal(editedRail.light.bubble, '#c2dbff');
  assert.deepEqual(editedRail.dark, sky.dark);

  const text = { text: '#18202a' };
  const classic = resolveTheme({ base: 'classic', light: text, dark: {} });
  assert.equal(classic.light['rail-ice'], classic.light.accent);
  assert.equal(classic.dark['rail-ice'], classic.dark.text);
});

test('explicit overrides take priority over fixed and copied tweaks', () => {
  const resolved = resolveTheme({ base: 'sky', light: { 'rail-selected': '#123456', 'rail-field': '#aabbcc44' }, dark: {} });
  assert.equal(resolved.light['rail-selected'], '#123456');
  assert.equal(resolved.light['rail-field'], '#aabbcc44');
  assert.equal(resolved.dark['rail-selected'], '#262c37');
  const classic = resolveTheme({ base: 'classic', light: {}, dark: { 'rail-ice': '#123456' } });
  assert.equal(classic.dark['rail-ice'], '#123456');
});

test('tweaks feed dependent colors, keep explicit values and copy final colors', () => {
  const sky = resolveTheme(presetDefinition('sky'));
  const overrides = { text: '#a0a0a0' };
  const color = derivePalette({ ...presetBases('sky', 'light'), ...overrides }, 'light', overrides, {
    muted: '#424242', 'secondary-text': '#eeeeee', 'rail-ice': { copy: 'terminal-text' },
  }, (mode, token) => sky[mode][token]);
  assert.equal(color('code-comment'), '#424242');
  assert.equal(color('secondary-text'), '#eeeeee');
  assert.notEqual(color('terminal-text'), overrides.text);
  assert.equal(color('rail-ice'), color('terminal-text'));
});

test('explicit colors are kept even when contrast fails and only the edited paper mode derives', () => {
  const paper = resolveTheme(presetDefinition('paper'));
  const resolved = resolveTheme({ base: 'paper', light: { accent: '#f8f4ec', muted: '#ffffff' }, dark: { 'ansi-1': '#889900' } });
  assert.equal(resolved.light.accent, '#f8f4ec');
  assert.equal(resolved.light.muted, '#ffffff');
  assert.equal(resolved.light['unread-dot'], '#f8f4ec');
  assert.ok(contrastWarnings(resolved.light).some(warning => warning.fg === 'accent'));
  assert.deepEqual(resolved.dark, { ...paper.dark, 'ansi-1': '#889900' });
});
