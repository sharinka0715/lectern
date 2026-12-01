import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHex } from '../src/shared/theme/color';
import { contrastWarnings } from '../src/shared/theme/derive';
import { presetIds } from '../src/shared/theme/presets';
import { presetDefinition, resolveTheme } from '../src/shared/theme/resolve';
import { modes, type CssToken, type Mode } from '../src/shared/theme/tokens';
import vectors from './fixtures/theme-presets.json';

test('built-in schemes are ordered and the reference fixture covers exactly the derived schemes', () => {
  assert.deepEqual(presetIds, ['paper', 'classic', 'bamboo', 'lagoon']);
  assert.deepEqual(Object.keys(vectors).sort(), presetIds.filter(id => id !== 'paper').sort());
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
    assert.equal(resolved.light['rail-field'], resolved.light['surface-raised'] + 'b3');
    assert.equal(resolved.dark['rail-field'], '#00000033');
    for (const mode of modes) {
      assert.equal(resolved[mode].shadow, resolved.light.text);
      assert.equal(resolved[mode].backdrop, resolved.light.text + '57');
    }
  });
}

test('explicit colors are kept even when contrast fails and only the edited paper mode derives', () => {
  const paper = resolveTheme(presetDefinition('paper'));
  const resolved = resolveTheme({ base: 'paper', light: { accent: '#f8f4ec', muted: '#ffffff' }, dark: { 'ansi-1': '#889900' } });
  assert.equal(resolved.light.accent, '#f8f4ec');
  assert.equal(resolved.light.muted, '#ffffff');
  assert.equal(resolved.light['unread-dot'], '#f8f4ec');
  assert.ok(contrastWarnings(resolved.light).some(warning => warning.fg === 'accent'));
  assert.deepEqual(resolved.dark, { ...paper.dark, 'ansi-1': '#889900' });
});
