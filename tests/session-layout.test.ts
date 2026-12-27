import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveSessionLayout, sessionScopeKey } from '../src/renderer/tabs/session-layout';
import { desktopPreferencesKey, loadDesktopState, sidePanelFor, SPECIAL_TAB_WORKSPACE } from '../src/renderer/desktop-state';

test('resolveSessionLayout chooses 3-tier adaptive mode per pane dimensions', () => {
  // 1360px window minus 256px sidebar => 1104px single pane => side-by-side
  const wide = resolveSessionLayout({ width: 1104, height: 840, panelOpen: true });
  assert.equal(wide.mode, 'side');
  assert.ok(wide.panelWidth >= 400 && wide.panelWidth <= 520);
  assert.equal(wide.panelWidth % 8, 0);

  // 1440px split window (589px pane width, 840px height) => stacked top/bottom
  const split1440 = resolveSessionLayout({ width: 589, height: 840, panelOpen: true });
  assert.equal(split1440.mode, 'stack');
  assert.ok(split1440.panelHeight >= 272 && split1440.panelHeight <= 400);
  assert.equal(split1440.panelHeight % 8, 0);

  // 1920px split window with collapsed sidebar (957px pane width) => side-by-side
  const split1920 = resolveSessionLayout({ width: 957, height: 840, panelOpen: true });
  assert.equal(split1920.mode, 'side');

  // 24px hysteresis around 920px avoids jitter when resizing
  assert.equal(resolveSessionLayout({ width: 904, height: 840, panelOpen: true, previousMode: 'side' }).mode, 'side');
  assert.equal(resolveSessionLayout({ width: 904, height: 840, panelOpen: true, previousMode: 'stack' }).mode, 'stack');
  assert.equal(resolveSessionLayout({ width: 890, height: 840, panelOpen: true, previousMode: 'side' }).mode, 'stack');

  // Narrow or short pane => switch mode
  assert.equal(resolveSessionLayout({ width: 480, height: 840, panelOpen: true }).mode, 'switch');
  assert.equal(resolveSessionLayout({ width: 700, height: 600, panelOpen: true }).mode, 'switch');

  // User layout overrides work when feasible
  assert.equal(resolveSessionLayout({ width: 1104, height: 840, panelOpen: true, override: 'stack' }).mode, 'stack');
  assert.equal(resolveSessionLayout({ width: 820, height: 840, panelOpen: true, override: 'side' }).mode, 'side');
});

test('sessionScopeKey distinguishes real conversations and ignores special tabs', () => {
  assert.equal(sessionScopeKey({ workspaceId: 'ws1', sessionId: 's1' }), '["ws1","s1"]');
  assert.equal(sessionScopeKey({ workspaceId: 'ws1', sessionId: '' }), '["ws1",""]');
  assert.equal(sessionScopeKey({ workspaceId: SPECIAL_TAB_WORKSPACE, sessionId: 'settings' }), undefined);
  assert.equal(sessionScopeKey(null), undefined);
});

test('loadDesktopState migrates legacy window side panel into per-conversation sidePanels', () => {
  const storageData = new Map<string, string>();
  storageData.set(desktopPreferencesKey, JSON.stringify({
    panes: { primary: { workspaceId: 'ws1', sessionId: 's1', title: 'Chat A' }, secondary: null },
    tabs: { primary: [{ workspaceId: 'ws1', sessionId: 's1', title: 'Chat A' }, { workspaceId: 'ws1', sessionId: 's2', title: 'Chat B' }], secondary: [] },
    side: {
      open: true,
      active: 0,
      direction: 'rows',
      ratio: 0.5,
      groups: [{
        shown: 'file:ws1:eval.html',
        tabs: [
          { key: 'file:ws1:eval.html', kind: 'file', title: 'eval.html', path: 'eval.html' },
          { key: 'activity:ws1:s2', kind: 'activity', title: '活动', owner: { workspaceId: 'ws1', sessionId: 's2' } },
        ],
      }],
    },
  }));
  const loaded = loadDesktopState({ getItem: key => storageData.get(key) ?? null });
  const panelA = sidePanelFor(loaded, sessionScopeKey({ workspaceId: 'ws1', sessionId: 's1' }));
  const panelB = sidePanelFor(loaded, sessionScopeKey({ workspaceId: 'ws1', sessionId: 's2' }));
  assert.equal(panelA.open, true);
  assert.equal(panelA.groups[0].tabs[0]?.key, 'file:ws1:eval.html');
  assert.equal(panelB.groups[0].tabs[0]?.key, 'activity:ws1:s2');
});
