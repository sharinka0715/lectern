import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ThemeEditor } from '../src/renderer/theme/ThemeEditor';
import { getLocale, setLocale } from '../src/shared/i18n';
import { presetDefinition } from '../src/shared/theme/resolve';

test('the editor labels color fields in both languages and shows the effective preset color', t => {
  const locale = getLocale();
  t.after(() => setLocale(locale));
  const globals = {
    document: { documentElement: { dataset: { theme: 'light' } } },
    window: { matchMedia: () => ({ matches: false }) },
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  for (const [language, label, pickLabel] of [
    ['zh-CN', '强调色', '选择强调色'],
    ['en', 'Accent', 'Pick Accent'],
  ] as const) {
    setLocale(language);
    const html = renderToStaticMarkup(createElement(ThemeEditor, {
      initial: { ...presetDefinition('sky'), name: 'Example' },
      close: () => {},
    }));
    const row = html.match(/<div\b[^>]*data-token="accent"[^>]*>(.*?)<\/div>/s)?.[1];
    assert.ok(row);
    const picker = row.match(/<input\b[^>]*type="color"[^>]*>/)?.[0];
    const hex = row.match(/<input\b[^>]*type="text"[^>]*>/)?.[0];
    const fieldLabel = row.match(/<label\b[^>]*for="([^"]+)"[^>]*>([^<]+)<\/label>/);
    assert.ok(picker?.includes('aria-label="' + pickLabel + '"'), language);
    assert.ok(hex && fieldLabel, language);
    assert.equal(fieldLabel[2], label);
    assert.equal(hex.match(/\bid="([^"]+)"/)?.[1], fieldLabel[1]);
    assert.doesNotMatch(hex, /\baria-label(?:ledby)?=/);
    const selected = html.match(/<div\b[^>]*data-token="rail-selected"[^>]*>(.*?)<\/div>/s)?.[1];
    assert.match(selected ?? '', /<input\b[^>]*type="text"[^>]*value="#f8fbfe"/);
    assert.doesNotMatch(selected ?? '', /theme-color-reset/);
  }
});
