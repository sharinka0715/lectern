import assert from 'node:assert/strict';
import test from 'node:test';
import { compileThemeCss, presetDefinition, resolveTheme } from '../src/shared/theme/resolve';

test('unmodified paper and equal paper overrides use the original stylesheet', () => {
  assert.equal(compileThemeCss(resolveTheme(presetDefinition('paper'))), '');
  assert.equal(compileThemeCss(resolveTheme({ base: 'paper', light: { 'danger-bg': '#f9ebe6' }, dark: {} })), '');
});

test('CSS uses page aliases, canonical colors, and light-only effect values without emitting ANSI', () => {
  const definition = { base: 'sky' as const, light: { accent: '#aa3366', 'ansi-1': '#abcdef' }, dark: {} };
  const resolved = resolveTheme(definition);
  const css = compileThemeCss(resolved);
  assert.match(css, /^:root\{[a-z0-9#:;(),\- {}]+\}$/);
  assert.match(css, /--accent:light-dark\(#aa3366,#6f9bff\);/);
  assert.match(css, /--rail-field:light-dark\(#ffffffb3,#00000033\);/);
  for (const name of ['surface', 'surface-raised', 'surface-muted', 'line', 'text', 'secondary-text', 'muted', 'hover', 'selected']) {
    assert.ok(css.includes('--page-' + name + ':light-dark('), name);
    assert.ok(!css.includes('--' + name + ':'), name);
  }
  assert.match(css, /--shadow-rgb:31 35 41;/);
  assert.match(css, /--backdrop:#1f232957;/);
  assert.doesNotMatch(css, /ansi-|abcdef/);
  assert.throws(() => compileThemeCss({ ...resolved, light: { ...resolved.light, accent: '#fff;}body{color:red' } }));
});
