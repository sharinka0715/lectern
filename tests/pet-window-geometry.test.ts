import assert from 'node:assert/strict';
import test from 'node:test';
import { petSizes } from '../src/shared/pet';
import { clampPet, defaultPetPosition, layoutPet, nearestPetDisplay, resizePet, restorePetPosition } from '../src/main/pet-window-geometry';

const primary = { id: 1, workArea: { x: 0, y: 30, width: 1000, height: 700 } };
const left = { id: 2, workArea: { x: -800, y: 0, width: 800, height: 600 } };
const displays = [primary, left];

test('panel layout keeps the sprite screen position for left, right, above and below', () => {
  const panel = { width: 300, height: 80 };
  const right = { ...petSizes.medium, x: 750, y: 400 };
  const above = layoutPet(right, displays, panel);
  assert.deepEqual(above, { align: 'right', vertical: 'above', bounds: { x: 594, y: 312, width: 300, height: 244 } });
  assert.equal(above.bounds.x + above.bounds.width - right.width, right.x);
  assert.equal(above.bounds.y + panel.height + 8, right.y);
  const top = { ...petSizes.medium, x: -750, y: 25 };
  const below = layoutPet(top, displays, panel);
  assert.deepEqual(below, { align: 'left', vertical: 'below', bounds: { ...top, width: 300, height: 244 } });
  assert.deepEqual(layoutPet(top, displays, { width: 0, height: 0 }).bounds, top);
  assert.equal(layoutPet(top, displays, { width: 40, height: 20 }).bounds.width, top.width);
});

test('saved positions clamp to the saved work area, or use the primary default after removal', () => {
  const size = petSizes.medium;
  assert.deepEqual(defaultPetPosition(size, primary), { ...size, x: 832, y: 550 });
  const saved = { version: 1, displayId: left.id, x: -1000, y: 1024 };
  assert.deepEqual(restorePetPosition(size, saved, displays, primary), { ...size, x: -800, y: 444 });
  assert.deepEqual(restorePetPosition(size, saved, [primary], primary), defaultPetPosition(size, primary));
  assert.deepEqual(restorePetPosition(size, { ...saved, x: '4' }, displays, primary), defaultPetPosition(size, primary));
  const sprite = { ...size, x: -450, y: 90 };
  assert.equal(nearestPetDisplay(sprite, displays).id, left.id);
  assert.deepEqual(clampPet(sprite, nearestPetDisplay(sprite, [primary])), { ...size, x: 0, y: 90 });
});

test('resizing holds the lower midpoint and clamps when the enlarged sprite reaches an edge', () => {
  const sprite = { x: 400, y: 200, ...petSizes.medium };
  const enlarged = resizePet(sprite, petSizes.large, displays);
  assert.equal(enlarged.x + enlarged.width / 2, sprite.x + sprite.width / 2);
  assert.equal(enlarged.y + enlarged.height, sprite.y + sprite.height);
  assert.deepEqual(resizePet({ ...sprite, x: 0, y: 30 }, petSizes.large, displays), { x: 0, y: 30, ...petSizes.large });
});
