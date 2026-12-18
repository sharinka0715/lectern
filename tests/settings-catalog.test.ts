import assert from "node:assert/strict";
import test from "node:test";
import { setLocale } from "../src/shared/i18n";
import {
  closeChatTab,
  closeTabsOutside,
  defaultAppearance,
  desktopState,
  isSpecialTab,
  loadDesktopState,
  openChat,
  openSpecialTab,
  setDesktop,
  showChat,
  SPECIAL_TAB_WORKSPACE,
  specialTabKind,
  specialTabTarget,
} from "../src/renderer/desktop-state";
import {
  countModifiedSettings,
  filterSettingsCatalog,
  MANAGE_PANELS,
  parseSettingsQuery,
  PREFERENCE_TREE,
  SETTING_ITEMS,
} from "../src/renderer/settings-catalog";

test("parseSettingsQuery extracts @modified and lowercased search terms", () => {
  assert.deepEqual(parseSettingsQuery("  Codex  @modified  cache "), {
    modifiedOnly: true,
    terms: ["codex", "cache"],
    rawText: "codex cache",
  });
  assert.deepEqual(parseSettingsQuery("font", true), {
    modifiedOnly: true,
    terms: ["font"],
    rawText: "font",
  });
  assert.deepEqual(parseSettingsQuery("", false), {
    modifiedOnly: false,
    terms: [],
    rawText: "",
  });
});

test("filterSettingsCatalog searches across categories, highlights @modified, and excludes Usage from Settings", () => {
  setLocale("zh-CN");
  const base = loadDesktopState({ getItem: () => null });
  assert.equal(countModifiedSettings(base), 0);
  // Usage is completely standalone and not inside Settings panels or items.
  assert.equal(MANAGE_PANELS.some(panel => panel.id.includes("usage")), false);
  assert.equal(SETTING_ITEMS.some(item => item.id.includes("usage")), false);
  assert.equal(PREFERENCE_TREE.flatMap(c => c.children).some(sub => sub.id.includes("usage")), false);

  const codexHit = filterSettingsCatalog("codex", false, base);
  assert.ok(codexHit.items.some(item => item.id === "codexAsyncQuestions"));
  assert.ok(codexHit.items.some(item => item.id === "defaultLaunchMode"));
  assert.ok(codexHit.panels.some(panel => panel.id === "manage.accounts"));

  const sshHit = filterSettingsCatalog("ssh", false, base);
  assert.ok(sshHit.panels.some(panel => panel.id === "manage.projects"));

  const modifiedState = { ...base, fontSize: 16, theme: "dark" as const };
  assert.equal(countModifiedSettings(modifiedState), 2);
  const modOnly = filterSettingsCatalog("@modified", false, modifiedState);
  assert.deepEqual(modOnly.items.map(i => i.id).sort(), ["fontSize", "theme"]);
  assert.equal(modOnly.panels.length, 0);

  // Reset returns state back to default.
  setDesktop({ fontSize: 16 });
  assert.equal(desktopState().fontSize, 16);
  SETTING_ITEMS.find(item => item.id === "fontSize")!.reset!();
  assert.equal(desktopState().fontSize, defaultAppearance.fontSize);

  // Per-CLI auto-compact threshold settings: session.agy subsection, search hit for all 3 CLIs, independent @modified & reset.
  assert.ok(PREFERENCE_TREE.flatMap(c => c.children).some(sub => sub.id === "session.agy"));
  const compactHit = filterSettingsCatalog("压缩", false, base);
  assert.deepEqual(
    compactHit.items.map(i => i.id).filter(id => id.endsWith("AutoCompact")).sort(),
    ["agyAutoCompact", "claudeAutoCompact", "codexAutoCompact"],
  );
  const compactState = { ...base, autoCompactThresholds: { claude: "200K", agy: "300K", codex: "" } };
  assert.equal(countModifiedSettings(compactState), 2);
  setDesktop({ autoCompactThresholds: { claude: "200K", agy: "300K", codex: "180K" } });
  SETTING_ITEMS.find(item => item.id === "agyAutoCompact")!.reset!();
  assert.deepEqual(desktopState().autoCompactThresholds, { claude: "200K", agy: "", codex: "180K" });
  SETTING_ITEMS.find(item => item.id === "claudeAutoCompact")!.reset!();
  SETTING_ITEMS.find(item => item.id === "codexAutoCompact")!.reset!();
  assert.deepEqual(desktopState().autoCompactThresholds, { claude: "", agy: "", codex: "" });
});

test("special tabs (settings and usage) survive closeTabsOutside and open cleanly", () => {
  const settingsTab = specialTabTarget("settings");
  const usageTab = specialTabTarget("usage");
  assert.equal(isSpecialTab(settingsTab), true);
  assert.equal(specialTabKind(settingsTab), "settings");
  assert.equal(specialTabKind(usageTab), "usage");
  assert.equal(isSpecialTab({ workspaceId: "ws-1", sessionId: "s-1", title: "chat" }), false);

  openSpecialTab("settings");
  openSpecialTab("usage");
  assert.ok(desktopState().tabs.primary.some(t => t.workspaceId === SPECIAL_TAB_WORKSPACE && t.sessionId === "settings"));
  assert.ok(desktopState().tabs.primary.some(t => t.workspaceId === SPECIAL_TAB_WORKSPACE && t.sessionId === "usage"));
  assert.equal(specialTabKind(desktopState().panes.primary), "usage");

  // Syncing workspace tabs must not close special tabs.
  closeTabsOutside(new Set(["ws-only"]));
  assert.ok(desktopState().tabs.primary.some(t => specialTabKind(t) === "settings"));
  assert.ok(desktopState().tabs.primary.some(t => specialTabKind(t) === "usage"));

  // Opening Settings from a middle chat tab and closing it returns focus to that chat tab.
  const a = { workspaceId: "ws-only", sessionId: "a", title: "A" };
  const b = { workspaceId: "ws-only", sessionId: "b", title: "B" };
  const c = { workspaceId: "ws-only", sessionId: "c", title: "C" };
  closeChatTab("primary", settingsTab);
  closeChatTab("primary", usageTab);
  openChat("primary", a);
  openChat("primary", b);
  openChat("primary", c);
  openChat("primary", b);
  assert.equal(desktopState().panes.primary?.sessionId, "b");
  openSpecialTab("settings");
  assert.equal(specialTabKind(desktopState().panes.primary), "settings");
  // An async folder/session update must never hijack an active special tab.
  showChat("primary", { workspaceId: "ws-only", sessionId: "b-resolved", title: "B Resolved" });
  assert.equal(specialTabKind(desktopState().panes.primary), "settings");
  closeChatTab("primary", settingsTab);
  assert.equal(desktopState().panes.primary?.sessionId, "b-resolved");
});
