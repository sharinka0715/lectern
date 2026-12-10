import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { petWindowBehavior } from '../src/main/pet-window-options';

test('the pet window takes a click without activating Lectern: a non-activating panel on macOS', () => {
  // macOS: clicking a window of a background app activates it and brings back its key window (the main window).
  assert.deepEqual(petWindowBehavior('darwin'), { focusable: false, type: 'panel' });
  for (const platform of ['win32', 'linux'] as const) assert.deepEqual(petWindowBehavior(platform), { focusable: false });
  // The pet window is made with these, not with options of its own.
  const source = readFileSync(new URL('../src/main/pet-window.ts', import.meta.url), 'utf8');
  assert.match(source, /\.\.\.petWindowBehavior\(process\.platform\)/);
  assert.doesNotMatch(source, /focusable: (?:true|false)/);
});
