import assert from 'node:assert/strict';
import test from 'node:test';
import { contrast, labToLch, labToRgb, lchToLab, mix, parseHex, rgbToLab, toHex, type RGB } from '../src/shared/theme/color';

test('hex shorthand, full hex and opt-in alpha round-trip as canonical hex', () => {
  for (const [given, expected] of [[' #AbC ', '#aabbcc'], ['#AA000F', '#aa000f'], ['#AABBCC00', '#aabbcc00'], ['#fffdf8b3', '#fffdf8b3']]) {
    const parsed = parseHex(given, true)!;
    assert.equal(toHex(parsed.rgb, parsed.alpha), expected);
  }
  assert.equal(parseHex('#012345ff'), undefined);
  assert.equal(parseHex('#abcd', true), undefined);
});

test('1000 deterministic eight-bit colors round-trip through OKLab and OKLCH within one channel step', () => {
  let state = 42;
  for (let i = 0; i < 1000; i++) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    const rgb: RGB = [(state >>> 16 & 255) / 255, (state >>> 8 & 255) / 255, (state & 255) / 255];
    const lab = rgbToLab(rgb);
    for (const converted of [labToRgb(lab), labToRgb(lchToLab(labToLch(lab)))]) {
      assert.ok(converted.every((channel, index) => Math.abs(channel - rgb[index]) <= 1 / 255), toHex(rgb));
    }
  }
});

test('black against white is 21:1 and OKLab mixing preserves both endpoints', () => {
  const black = parseHex('#000')!.rgb, white = parseHex('#fff')!.rgb;
  assert.equal(contrast(black, white), 21);
  const colors = ['#e49322', '#8955c0'].map(value => parseHex(value)!.rgb);
  assert.deepEqual(mix(colors[0], colors[1], 0), colors[0]);
  assert.deepEqual(mix(colors[0], colors[1], 1), colors[1]);
});
