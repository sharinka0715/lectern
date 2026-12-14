import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { desktopPreferencesKey, desktopState, loadDesktopState, setDesktop } from '../src/renderer/desktop-state';
import { t } from '../src/shared/i18n';
import { prefs } from '../src/shared/locales/prefs';

// UI v3, T04: Settings › Chat layout › Preview tabs (previewTabs). On by default, also for preferences saved before it
// existed; only an explicit false turns it off.
const read = (json: string | null) => loadDesktopState({ getItem: () => json }).previewTabs;

test('preview tabs are on by default and for older preferences', () => {
  assert.equal(read(null), true);
  assert.equal(read('{}'), true);
  assert.equal(read('{"theme":"dark","tabs":{"primary":[],"secondary":[]}}'), true);
  assert.equal(read('{"previewTabs":true}'), true);
  // Anything but false keeps the default; unreadable preferences too.
  for (const value of ['0', '"off"', 'null', '[]']) assert.equal(read(`{"previewTabs":${value}}`), true, value);
  assert.equal(read('not json'), true);
  assert.equal(read('{"previewTabs":false}'), false);
});

function fakeStorage(t: TestContext) {
  const rows = new Map<string, string>();
  const localStorage = { getItem: (key: string) => rows.get(key) ?? null, setItem: (key: string, value: string) => { rows.set(key, value); } };
  for (const [name, value] of Object.entries({ localStorage, window: { localStorage } })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : Reflect.deleteProperty(globalThis, name));
  }
  return () => JSON.parse(rows.get(desktopPreferencesKey) ?? '{}');
}

test('turning preview tabs off is saved and read back; turning them on again too', t => {
  const saved = fakeStorage(t);
  setDesktop({ previewTabs: false });
  assert.equal(desktopState().previewTabs, false);
  assert.equal(saved().previewTabs, false);
  assert.equal(loadDesktopState().previewTabs, false);
  // Another setting saved later keeps the choice.
  setDesktop({ chatLineHeight: 150 });
  assert.equal(loadDesktopState().previewTabs, false);
  setDesktop({ previewTabs: true });
  assert.equal(saved().previewTabs, true);
  assert.equal(loadDesktopState().previewTabs, true);
});

test('the setting and its note are written in both languages', () => {
  for (const key of ['previewTabs', 'previewTabsNote'] as const) {
    const [zh, en]: readonly string[] = prefs[key];
    assert.ok(zh && en, key);
    assert.notEqual(zh, en, key);
  }
  assert.ok(['预览页签', 'Preview tabs'].includes(t('prefs.previewTabs')));
});
