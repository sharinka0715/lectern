import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { findTabBarDropTarget } from "../src/main/window-manager";
import { SessionViews } from "../src/main/session-views";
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
