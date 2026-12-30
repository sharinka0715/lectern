import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { computeDraggedWindowBounds, findTabBarDropTarget } from "../src/main/window-manager";
import { SessionViews } from "../src/main/session-views";
import { clampInlineTranslate, computeHoverSlotIndex, verticalTearOffDistance } from "../src/renderer/tabs/tab-drag-math";
import { loadDesktopState } from "../src/renderer/desktop-state";
import type { SessionSnapshot } from "../src/shared/types";

test("findTabBarDropTarget merges drops over another window's Chrome tab strip and ignores self or outside", () => {
  const windows = [
    { windowId: "main", bounds: { x: 100, y: 100, width: 1200, height: 840 }, focused: false },
    { windowId: "win-2", bounds: { x: 1400, y: 100, width: 1100, height: 800 }, focused: true },
  ];
  // Dropped over win-2's tab strip (y=120) from main -> merges into win-2 with clientX = 350.
  assert.deepEqual(findTabBarDropTarget({ x: 1750, y: 120 }, windows, "main"), { windowId: "win-2", clientX: 350 });
  // Dropped over main's tab strip (y=130) from win-2 -> merges into main with clientX = 600.
  assert.deepEqual(findTabBarDropTarget({ x: 700, y: 130 }, windows, "win-2"), { windowId: "main", clientX: 600 });
  // Dropped on own window's tab strip -> ignored.
  assert.equal(findTabBarDropTarget({ x: 1750, y: 120 }, windows, "win-2"), undefined);
  // Dropped in content body far below another window's tab strip -> does not merge.
  assert.equal(findTabBarDropTarget({ x: 700, y: 420 }, windows, "win-2"), undefined);
  // Dropped in empty desktop space -> does not merge.
  assert.equal(findTabBarDropTarget({ x: 2600, y: 500 }, windows, "main"), undefined);
  // Magnetic hysteresis: outside normal enter band (y=178 -> +78 > 66), but stays docked when sticky on win-2 (+78 <= 92).
  assert.equal(findTabBarDropTarget({ x: 1750, y: 178 }, windows, "main"), undefined);
  assert.deepEqual(findTabBarDropTarget({ x: 1750, y: 178 }, windows, "main", "win-2"), { windowId: "win-2", clientX: 350 });
  // Pulling past the sticky exit band (+98 > 92) cleanly releases the dock.
  assert.equal(findTabBarDropTarget({ x: 1750, y: 198 }, windows, "main", "win-2"), undefined);
});

test("tab-drag geometry keeps reserved slot oscillation-free and locks dragged window under cursor", () => {
  // Three tabs of width 150 at x = [100, 252, 404].
  const base = [{ left: 100, width: 150 }, { left: 252, width: 150 }, { left: 404, width: 150 }];
  assert.equal(computeHoverSlotIndex(150, base), 0);
  assert.equal(computeHoverSlotIndex(260, base), 1);
  assert.equal(computeHoverSlotIndex(450, base), 2);
  assert.equal(computeHoverSlotIndex(620, base), 3);

  // With a 172px placeholder expanded at slot 1, tabs 1 & 2 shift right by 172px: hovering anywhere inside
  // the placeholder or left half of tab 1 must STILL compute slot 1 (zero oscillation!).
  const shifted = [{ left: 100, width: 150 }, { left: 424, width: 150 }, { left: 576, width: 150 }];
  assert.equal(computeHoverSlotIndex(260, shifted, 1, 172), 1);
  assert.equal(computeHoverSlotIndex(320, shifted, 1, 172), 1);
  assert.equal(computeHoverSlotIndex(160, shifted, 1, 172), 0);
  assert.equal(computeHoverSlotIndex(360, shifted, 1, 172), 2);

  assert.equal(verticalTearOffDistance(20, 6, 40), 0);
  assert.equal(verticalTearOffDistance(74, 6, 40), 34);
  assert.equal(verticalTearOffDistance(-30, 6, 40), 36);
  assert.equal(clampInlineTranslate(150, 50, 120, 140, 80, 500), -20);
  assert.equal(clampInlineTranslate(20, 50, 120, 140, 80, 500), -40);
  assert.deepEqual(computeDraggedWindowBounds({ x: 900, y: 300 }, { x: 140, y: 20 }, { width: 1100, height: 800 }), {
    x: 760, y: 280, width: 1100, height: 800,
  });
});

test("loadDesktopState retires legacy in-window split and merges secondary tabs into primary without losing tabs", () => {
  const legacy = {
    split: true,
    active: "secondary",
    panes: {
      primary: { workspaceId: "w1", sessionId: "s1", title: "A" },
      secondary: { workspaceId: "w1", sessionId: "s2", title: "B" },
    },
    tabs: {
      primary: [{ workspaceId: "w1", sessionId: "s1", title: "A" }],
      secondary: [{ workspaceId: "w1", sessionId: "s2", title: "B" }, { workspaceId: "w1", sessionId: "s1", title: "A" }],
    },
  };
  const migrated = loadDesktopState({ getItem: () => JSON.stringify(legacy) });
  assert.equal(migrated.split, false);
  assert.equal(migrated.active, "primary");
  assert.deepEqual(migrated.tabs.secondary, []);
  assert.deepEqual(migrated.tabs.primary.map(t => t.sessionId), ["s1", "s2"]);
  assert.equal(migrated.panes.secondary, null);
});

test("SessionViews.holdTransfer keeps an already-loaded reader alive across window detach with zero reload", async () => {
  let watchCount = 0;
  let detachCount = 0;
  const makeFakeController = () => {
    const emitter = new EventEmitter();
    const ctrl: any = Object.assign(emitter, {
      currentSnapshot: undefined as SessionSnapshot | undefined,
      kept: false,
      background: false,
      sibling: () => makeFakeController(),
      setKept(v: boolean) { this.kept = v; },
      setBackground(v: boolean) { this.background = v; },
      setWindowsHidden() {},
      releaseHandoffHistory() {},
      releaseSubagents() {},
      releaseTaskOutputs() {},
      setTerminalVisible() {},
      async watchSession(workspaceId: string, sessionId: string) {
        watchCount++;
        const snap: SessionSnapshot = {
          workspaceId,
          sessionId,
          messages: [{ id: "m1", role: "assistant", text: "already loaded", tools: [], source: "jsonl", status: "complete" }],
          screen: "",
          status: "idle",
        };
        this.currentSnapshot = snap;
        return snap;
      },
      async detach() { detachCount++; },
      async dispose() {},
    });
    return ctrl;
  };

  const views = new SessionViews(makeFakeController(), () => {});
  views.setOpenChatsForWindow("main", [{ workspaceId: "ws1", sessionId: "s1" }]);
  const first = await views.watch("ws1", "s1", "primary");
  assert.equal(watchCount, 1);
  assert.equal(first.messages[0].text, "already loaded");

  // Begin cross-window transfer: pin reader, peek snapshot, then source window drops tab & unwatchs.
  views.holdTransfer("ws1", "s1", 5_000);
  assert.equal(views.peekSnapshot("ws1", "s1")?.messages[0].text, "already loaded");
  views.release("primary");
  views.setOpenChatsForWindow("main", []);
  assert.equal(detachCount, 0, "reader must stay alive while transfer hold is active");

  // Destination window attaches to the existing reader without triggering a second watchSession!
  const inherited = await views.watch("ws1", "s1", "win-2:primary");
  assert.equal(watchCount, 1, "zero reload: existing reader reused directly");
  assert.equal(inherited.messages[0].text, "already loaded");
  views.close();
});
