import assert from 'node:assert/strict';
import test from 'node:test';
import { applyOpen, planOpen } from '../src/renderer/tabs/preview-rule';

// UI v3 T01: VS Code's preview tab (editorGroupModel.ts; the spec's appendix E). Strips are written as letters, the
// shown tab in capitals, the preview tab followed by '*'.
function strip(spec: string) {
  const tabs = spec.split(' ').filter(Boolean);
  return { names: tabs.map(tab => tab.replace('*', '').toLowerCase()), shape: {
    count: tabs.length, shown: tabs.findIndex(tab => tab !== tab.toLowerCase()), preview: tabs.findIndex(tab => tab.endsWith('*')) } };
}
const open = (spec: string, keep: boolean) => {
  const { names, shape } = strip(spec), plan = planOpen(shape, keep);
  return { plan, after: applyOpen(names, plan, 'x').join(' ') };
};

test('a preview replaces the shown preview tab in its very place', () => {
  assert.deepEqual(open('a B*  c', false), { plan: { remove: 1, index: 1, preview: true }, after: 'a x c' });
});

test('a preview opened from a kept tab goes right of it; the preview tab elsewhere goes', () => {
  assert.deepEqual(open('a* b C d', false), { plan: { remove: 0, index: 2, preview: true }, after: 'b c x d' }, 'the old one before: one place left');
  assert.deepEqual(open('A b c* d', false), { plan: { remove: 2, index: 1, preview: true }, after: 'a x b d' }, 'the old one after: the place stays');
  assert.deepEqual(open('a B c', false), { plan: { index: 2, preview: true }, after: 'a b x c' }, 'no preview tab: nothing goes');
});

test('opening to keep leaves the preview tab alone', () => {
  assert.deepEqual(open('a B* c', true), { plan: { index: 2, preview: false }, after: 'a b x c' });
  assert.deepEqual(open('a* b C', true), { plan: { index: 3, preview: false }, after: 'a b c x' });
});

test('an empty strip, or none shown: at the end', () => {
  assert.deepEqual(open('', false), { plan: { index: 0, preview: true }, after: 'x' });
  assert.deepEqual(open('', true), { plan: { index: 0, preview: false }, after: 'x' });
  assert.deepEqual(open('a b*', false), { plan: { remove: 1, index: 1, preview: true }, after: 'a x' });
  assert.deepEqual(open('a b', true), { plan: { index: 2, preview: false }, after: 'a b x' });
});

test('the only tab a preview, shown: replaced in place', () => {
  assert.deepEqual(open('A*', false), { plan: { remove: 0, index: 0, preview: true }, after: 'x' });
});
