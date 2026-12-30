import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { normalizeColor, toHex } from '../src/shared/theme/color';
import { DEFAULT_FONT_MONO, DEFAULT_FONT_SANS } from '../src/shared/theme/fonts';
import { presetDefinition, resolveTheme } from '../src/shared/theme/resolve';
import { cssProperty, isAnsi, tokens, type CssToken } from '../src/shared/theme/tokens';

const css = readFileSync(new URL('../src/renderer/styles.css', import.meta.url), 'utf8');
const root = css.match(/:root\s*\{([^}]+)\}/)![1];
const properties = new Map([...root.matchAll(/^\s*(--[\w-]+): ([^;]+);/gm)].map(([, key, value]) => [key, value]));
function alphaHex(value: string): string {
  const [, r, g, b, a] = value.match(/^rgb\((\d+) (\d+) (\d+) \/ (\d+)%\)$/)!;
  return toHex([+r / 255, +g / 255, +b / 255], +a / 100);
}

test('paper reproduces every root CSS color, including legacy alpha percentages', () => {
  const paper = resolveTheme(presetDefinition('paper'));
  for (const token of tokens) {
    if (isAnsi(token)) {
      assert.equal(paper.light[token], undefined);
      assert.equal(paper.dark[token], undefined);
      continue;
    }
    const name = token === 'shadow' ? '--shadow-rgb' : cssProperty(token as CssToken);
    const value = properties.get(name);
    assert.ok(value, `Missing CSS custom property ${name} for Paper`);
    let light: string | undefined, dark: string | undefined;
    if (token === 'shadow') {
      const [r, g, b] = value.split(' ').map(Number);
      light = dark = toHex([r / 255, g / 255, b / 255]);
    } else if (token === 'backdrop') {
      light = dark = alphaHex(value);
    } else {
      const [, a, b] = value.match(/^light-dark\((.+), (.+)\)$/)!;
      [light, dark] = token === 'rail-field' ? [alphaHex(a), alphaHex(b)] : [normalizeColor(a), normalizeColor(b)];
    }
    assert.equal(paper.light[token], light, 'light ' + token);
    assert.equal(paper.dark[token], dark, 'dark ' + token);
  }
});

test('default font stacks exactly match the stylesheet', () => {
  assert.equal(DEFAULT_FONT_SANS, properties.get('--font-sans'));
  assert.equal(DEFAULT_FONT_MONO, properties.get('--font-mono'));
});
