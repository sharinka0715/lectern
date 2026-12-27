import assert from "node:assert/strict";
import test from "node:test";
import {
  clampSidebarWidth,
  commitSidebarWidth,
  loadSidebarWidth,
  reloadSidebarWidth,
  setSidebarDraftWidth,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_STORAGE_KEY,
  sidebarWidthState,
  subscribeSidebarWidth,
} from "../src/renderer/sidebar-width";

test("sidebar width restores pre-0.6.0 default (304) and range (208..480)", () => {
  assert.equal(SIDEBAR_DEFAULT_WIDTH, 304);
  assert.equal(SIDEBAR_MIN_WIDTH, 208);
  assert.equal(SIDEBAR_MAX_WIDTH, 480);
  assert.equal(clampSidebarWidth(100), 208);
  assert.equal(clampSidebarWidth(600), 480);
  assert.equal(clampSidebarWidth(400, 350), 350);
  assert.equal(loadSidebarWidth({ getItem: () => null }), 304);
  assert.equal(loadSidebarWidth({ getItem: () => "420" }), 420);
  assert.equal(loadSidebarWidth({ getItem: () => "150" }), 304);
  assert.equal(loadSidebarWidth({ getItem: () => "700" }), 304);
});

test("shared sidebar width store broadcasts live drafts and persisted commits", () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
  };
  let notifications = 0;
  const unsub = subscribeSidebarWidth(() => { notifications++; });
  try {
    commitSidebarWidth(368, storage);
    assert.equal(store.get(SIDEBAR_STORAGE_KEY), "368");
    assert.deepEqual(sidebarWidthState(), { preferred: 368, draft: null });

    setSidebarDraftWidth(412);
    assert.deepEqual(sidebarWidthState(), { preferred: 368, draft: 412 });

    store.set(SIDEBAR_STORAGE_KEY, "260");
    reloadSidebarWidth(storage);
    assert.deepEqual(sidebarWidthState(), { preferred: 260, draft: null });
    assert.ok(notifications >= 3);
  } finally {
    unsub();
    commitSidebarWidth(SIDEBAR_DEFAULT_WIDTH, storage);
  }
});
