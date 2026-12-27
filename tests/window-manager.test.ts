import assert from 'node:assert/strict';
import test from 'node:test';
import { computeDetachedBounds, scopedViewSlot, WindowCoordinator } from '../src/main/window-manager';
import { isValidViewSlot } from '../src/shared/types';

test('WindowCoordinator assigns 1-based indices, tracks focus, roster and tab ownership', () => {
  const coord = new WindowCoordinator();
  const w1 = coord.register('main', 101, { windowId: 'main', primary: true });
  const w2 = coord.register('win-a', 102, {
    windowId: 'win-a',
    primary: false,
    initialTab: { workspaceId: 'ws1', sessionId: 's1', title: 'Chat 1' },
  });
  assert.equal(w1.index, 1);
  assert.equal(w2.index, 2);
  assert.equal(coord.focusedWindowId, 'win-a');
  assert.equal(coord.hasWebContentsId(101), true);
  assert.equal(coord.hasWebContentsId(999), false);

  coord.updateTabs('main', [
    { workspaceId: 'ws1', sessionId: 's2', title: 'Chat 2' },
    { workspaceId: '__lectern__', sessionId: 'settings', title: 'Settings', special: 'settings' },
  ]);
  coord.setFocused('main');

  const roster = coord.roster();
  assert.equal(roster.length, 2);
  assert.equal(roster[0].windowId, 'main');
  assert.equal(roster[0].focused, true);
  assert.equal(roster[1].windowId, 'win-a');
  assert.equal(roster[1].focused, false);

  // findOwner skips self window and special tabs
  assert.equal(coord.findOwner('ws1', 's1', 'main')?.windowId, 'win-a');
  assert.equal(coord.findOwner('ws1', 's1', 'win-a'), undefined);
  assert.equal(coord.findOwner('__lectern__', 'settings', 'win-a'), undefined);

  // Unregistering frees index 2 so the next window reuses it cleanly
  coord.unregister('win-a');
  assert.equal(coord.size, 1);
  assert.equal(coord.hasWebContentsId(102), false);
  const w3 = coord.register('win-b', 103, { windowId: 'win-b', primary: false });
  assert.equal(w3.index, 2);
});

test('computeDetachedBounds places torn-off window under cursor and clamps to multi-monitor workArea', () => {
  // Secondary monitor to the left of primary display (negative X coordinates)
  const leftScreen = { x: -1920, y: 0, width: 1920, height: 1080 };
  const placed = computeDetachedBounds({ x: -1200, y: 300 }, leftScreen, { width: 1120, height: 820 });
  assert.equal(placed.width, 1120);
  assert.equal(placed.height, 820);
  assert.ok(placed.x >= leftScreen.x && placed.x + placed.width <= leftScreen.x + leftScreen.width);
  assert.ok(placed.y >= leftScreen.y && placed.y + placed.height <= leftScreen.y + leftScreen.height);

  // Near bottom-right corner clamps cleanly inside screen
  const corner = computeDetachedBounds({ x: 1900, y: 1050 }, { x: 0, y: 25, width: 1920, height: 1055 }, { width: 1120, height: 820 });
  assert.equal(corner.x, 1920 - 1120);
  assert.equal(corner.y, 25 + 1055 - 820);

  // Without cursor point, cascades cleanly centered
  const c0 = computeDetachedBounds(undefined, { x: 0, y: 0, width: 1600, height: 1000 }, { width: 1000, height: 700 }, 0);
  const c1 = computeDetachedBounds(undefined, { x: 0, y: 0, width: 1600, height: 1000 }, { width: 1000, height: 700 }, 1);
  assert.equal(c1.x - c0.x, 28);
  assert.equal(c1.y - c0.y, 28);
});

test('scopedViewSlot and isValidViewSlot isolate per-window views while preserving main compatibility', () => {
  assert.equal(scopedViewSlot('main', 'primary'), 'primary');
  assert.equal(scopedViewSlot('main', 'secondary'), 'secondary');
  assert.equal(scopedViewSlot('win-12ab', 'primary'), 'win-12ab:primary');
  assert.equal(scopedViewSlot('win-12ab', 'secondary'), 'win-12ab:secondary');

  assert.equal(isValidViewSlot('primary'), true);
  assert.equal(isValidViewSlot('secondary'), true);
  assert.equal(isValidViewSlot('win-12ab:primary'), true);
  assert.equal(isValidViewSlot('win-12ab:secondary'), true);
  assert.equal(isValidViewSlot('win-12ab:third'), false);
  assert.equal(isValidViewSlot('../evil:primary'), false);
  assert.equal(isValidViewSlot(''), false);
});
