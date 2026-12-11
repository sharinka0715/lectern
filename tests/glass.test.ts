import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { glassEnabled, glassOverride, glassPreferenceOf, gpuCompositingEnabled } from '../src/shared/glass';
import { defaultAppearance, loadDesktopState } from '../src/renderer/desktop-state';

test('glass needs confirmed GPU compositing, outside automated runs, unless forced or turned off', () => {
  // No answer from the main process yet: the first frame is solid.
  assert.equal(glassEnabled('auto', undefined), false);
  assert.equal(glassEnabled('auto', { gpuCompositing: true }), true);
  assert.equal(glassEnabled('auto', { gpuCompositing: false }), false);
  assert.equal(glassEnabled('auto', { gpuCompositing: true, glass: 'never' }), false);
  assert.equal(glassEnabled('auto', { gpuCompositing: false, glass: 'forced' }), true);
  for (const glass of [undefined, 'forced', 'never'] as const)
    for (const gpuCompositing of [false, true]) assert.equal(glassEnabled('off', { gpuCompositing, glass }), false);
});

test('LECTERN_GLASS=1 forces glass, automated runs never have it, otherwise the GPU decides', () => {
  assert.equal(glassOverride({}, false), undefined);
  assert.equal(glassOverride({}, true), 'never');
  assert.equal(glassOverride({ LECTERN_GLASS: '1' }, true), 'forced');
  assert.equal(glassOverride({ LECTERN_GLASS: '1' }, false), 'forced');
  assert.equal(glassOverride({ LECTERN_GLASS: '0' }, true), 'never');
});

test('only hardware compositing counts as GPU compositing', () => {
  assert.equal(gpuCompositingEnabled({ gpu_compositing: 'enabled' }), true);
  assert.equal(gpuCompositingEnabled({ gpu_compositing: 'enabled_force' }), true);
  for (const value of ['disabled_software', 'unavailable_software', 'disabled_off', undefined])
    assert.equal(gpuCompositingEnabled({ gpu_compositing: value }), false);
  assert.equal(gpuCompositingEnabled(undefined), false);
});

test('the transparency preference defaults to automatic, also for older preferences', () => {
  const read = (json: string | null) => loadDesktopState({ getItem: () => json }).glass;
  assert.equal(defaultAppearance.glass, 'auto');
  assert.equal(read(null), 'auto');
  assert.equal(read('{"theme":"dark"}'), 'auto');
  assert.equal(read('{"glass":"off"}'), 'off');
  assert.equal(read('{"glass":"on"}'), 'auto');
  assert.equal(glassPreferenceOf(42), 'auto');
});

test('backdrop filters only come from the material tokens: no whole-window blur', () => {
  const renderer = new URL('../src/renderer/', import.meta.url);
  // The :root block's material filters (--glass-filter, --glass-thin-filter, --tabbar-filter …).
  const root = readFileSync(new URL('styles.css', renderer), 'utf8').match(/:root\s*\{([^}]+)\}/)![1];
  const tokens = new Set([...root.matchAll(/^\s*(--[\w-]+-filter):/gm)].map(([, name]) => name));
  assert.ok(tokens.has('--glass-filter') && tokens.has('--glass-thin-filter'));
  const failures: string[] = [];
  for (const folder of ['', 'theme/']) {
    for (const file of readdirSync(new URL(folder, renderer)).filter(name => name.endsWith('.css'))) {
      const css = readFileSync(new URL(folder + file, renderer), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      for (const [, value] of css.matchAll(/backdrop-filter\s*:\s*([^;}]+)/g))
        if (!tokens.has(/^var\((--[\w-]+)\)$/.exec(value.trim())?.[1] ?? '')) failures.push(folder + file + ': ' + value.trim());
    }
  }
  assert.deepEqual(failures, []);
});
