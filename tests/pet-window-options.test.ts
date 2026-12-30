import test from 'node:test';
import assert from 'node:assert/strict';
import { petWindowBehavior } from '../src/main/pet-window-options';

test('the pet window takes a click without activating Lectern: a non-activating panel on macOS', () => {
  // macOS: clicking a window of a background app activates it and brings back its key window (the main window).
  assert.deepEqual(petWindowBehavior('darwin'), { focusable: false, type: 'panel' });
  for (const platform of ['win32', 'linux'] as const) assert.deepEqual(petWindowBehavior(platform), { focusable: false });
});
