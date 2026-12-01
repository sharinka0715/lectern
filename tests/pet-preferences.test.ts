import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultPetPreferences } from '../src/shared/pet';
import { loadDesktopState } from '../src/renderer/desktop-state';

const load = (value: unknown) => loadDesktopState({
  getItem: key => key === 'lectern.desktop.preferences.v1' ? JSON.stringify(value) : null,
}).pet;

test('older desktop preferences keep the pet off by default', () => {
  assert.deepEqual(load(null), defaultPetPreferences);
  assert.deepEqual(load({ theme: 'dark' }), defaultPetPreferences);
  assert.deepEqual(load({ pet: ['small', true] }), defaultPetPreferences);
});

test('pet preferences validate every stored field independently', () => {
  assert.deepEqual(load({
    pet: {
      enabled: true, petKey: 'codex:小书', size: 'large', notifyWaiting: false, notifyDone: 0,
      notifyError: false, showTitles: false, quietWhenFocused: 'true', overFullscreen: true,
    },
  }), {
    ...defaultPetPreferences, enabled: true, petKey: 'codex:小书', size: 'large', notifyWaiting: false,
    notifyError: false, showTitles: false, overFullscreen: true,
  });
  for (const key of ['local:folio', 'codex:', 'imported:' + 'x'.repeat(201)]) {
    assert.deepEqual(load({ pet: { petKey: key, size: 'tiny', enabled: 'true' } }), defaultPetPreferences);
  }
});
