import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampPan,
  clampScale,
  computeFitScale,
  stepZoomScale,
  wheelDeltaPx,
  wheelZoomFactor,
  zoomAtPoint,
} from '../src/renderer/image-viewer-math';

test('computeFitScale fits both landscape, portrait, and tiny images cleanly', () => {
  const fitWide = computeFitScale({ width: 2000, height: 1000 }, { width: 1032, height: 732 }, 16);
  assert.equal(fitWide, 0.5);
  const fitTall = computeFitScale({ width: 500, height: 2000 }, { width: 1032, height: 1032 }, 16);
  assert.equal(fitTall, 0.5);
  const fitTiny = computeFitScale({ width: 2, height: 2 }, { width: 832, height: 632 }, 16);
  assert.equal(fitTiny, 300);
});

test('wheelZoomFactor zooms in on negative deltaY and out on positive deltaY smoothly', () => {
  assert.ok(wheelZoomFactor(-100) > 1.2 && wheelZoomFactor(-100) < 1.45);
  assert.ok(wheelZoomFactor(100) < 0.85 && wheelZoomFactor(100) > 0.65);
  assert.equal(wheelZoomFactor(0), 1);
  // Huge single-event spike is clamped so it never jumps wildly.
  assert.equal(wheelZoomFactor(-10000), wheelZoomFactor(-240));
  assert.equal(wheelDeltaPx(3, 1), 72);
  assert.equal(wheelDeltaPx(1, 2, 500), 500);
});

test('zoomAtPoint keeps the cursor anchor pixel stationary on screen', () => {
  const image = { width: 1000, height: 800 };
  const viewport = { width: 1000, height: 800 };
  const fit = computeFitScale(image, viewport, 0);
  const anchor = { x: 120, y: -80 };
  const before = { scale: 1, pan: { x: 20, y: -10 } };
  const imageXBefore = (anchor.x - before.pan.x) / before.scale;
  const imageYBefore = (anchor.y - before.pan.y) / before.scale;

  const after = zoomAtPoint(before, 2.5, anchor, image, viewport, fit);
  assert.equal(after.scale, 2.5);
  const imageXAfter = (anchor.x - after.pan.x) / after.scale;
  const imageYAfter = (anchor.y - after.pan.y) / after.scale;
  assert.ok(Math.abs(imageXAfter - imageXBefore) < 1e-6);
  assert.ok(Math.abs(imageYAfter - imageYBefore) < 1e-6);
});

test('clampPan keeps at least a reachable portion of the image in view', () => {
  const image = { width: 400, height: 300 };
  const viewport = { width: 800, height: 600 };
  const clamped = clampPan({ x: 9999, y: -9999 }, image, viewport, 1);
  // Half-widths = 400 + 200 = 600, keep 64px visible -> max 536.
  assert.equal(clamped.x, 536);
  assert.equal(clamped.y, -386);
});

test('stepZoomScale and clampScale stay within dynamic bounds', () => {
  const fit = 0.5;
  assert.ok(stepZoomScale(1, 1, fit) > 1);
  assert.ok(stepZoomScale(1, -1, fit) < 1);
  assert.equal(clampScale(0.0001, fit), 0.1);
  assert.equal(clampScale(999, fit), 16);
});
