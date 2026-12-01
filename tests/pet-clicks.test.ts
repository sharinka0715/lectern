import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyPetClick } from '../src/renderer/pet/clicks';

test('two releases less than 250 ms apart make a double click', () => {
  assert.equal(classifyPetClick(0), 'double');
  assert.equal(classifyPetClick(100), 'double');
  assert.equal(classifyPetClick(249.9), 'double');
});

test('a release at or beyond 250 ms does not combine with the preceding click', () => {
  assert.equal(classifyPetClick(250), 'single');
  assert.equal(classifyPetClick(251), 'single');
});
