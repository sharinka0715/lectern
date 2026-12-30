import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseClaudeProfile } from "../src/backend/claude-profile";
import { ClaudeQuotaService, ClaudeQuotaStore } from "../src/main/claude-quota-service";
import { accountKey, type AccountsState } from "../src/shared/accounts";
import { claudeAccountKey, type ClaudeQuotaState } from "../src/shared/claude-quota";
import { loadDesktopState } from "../src/renderer/desktop-state";
import { buildSidebarQuota, compactQuotaParts, quotaAgeBucket, remainingLevel } from "../src/renderer/sidebar-quota";

test("parseClaudeProfile extracts only non-secret oauthAccount profile fields", () => {
  assert.deepEqual(
    parseClaudeProfile(JSON.stringify({ email: "alice@example.com", org: "Acme", plan: "Max" })),
    { email: "alice@example.com", organization: "Acme", plan: "Max" },
  );
  assert.equal(parseClaudeProfile(""), undefined);
  assert.equal(parseClaudeProfile("{bad json"), undefined);
  assert.equal(parseClaudeProfile(JSON.stringify({ email: "not-an-email" })), undefined);
});

test("ClaudeQuotaService observes live 5h/7d quotas, migrates machine fallback seamlessly, and persists across restarts", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lectern-claude-quota-"));
  try {
    let now = 1_700_000_000_000;
    const emitted: ClaudeQuotaState[] = [];
    const store = new ClaudeQuotaStore(dir);
    let resolveProfile: ((value: { email: string; organization?: string; plan?: string } | undefined) => void) | undefined;
    const service = new ClaudeQuotaService({
      store,
      readProfile: () => new Promise(res => { resolveProfile = res; }),
      emit: s => emitted.push(s),
      title: () => "Build feature",
      now: () => now,
    });

    // Non-Claude or non-subscription routes are ignored.
    service.observe({
      workspaceId: "w1", sessionId: "s1", paneId: "%1", statusLineManaged: true,
      statusLine: { fiveHour: { usedPercentage: 20 }, nonSubscriptionRoute: "gateway" },
    }, { kind: "local" });
    assert.equal(service.state().accounts.length, 0);

    // Live Claude observation records immediately under machine fallback while profile probe is in flight.
    service.observe({
      workspaceId: "w1", sessionId: "s1", paneId: "%1", statusLineManaged: true,
      statusLine: { fiveHour: { usedPercentage: 18, resetsAt: Math.floor(now / 1000) + 7200 }, sevenDay: { usedPercentage: 36 } },
    }, { kind: "local" });
    const beforeProfile = service.state().accounts;
    assert.equal(beforeProfile.length, 1);
    assert.equal(beforeProfile[0].email, "");
    assert.equal(beforeProfile[0].usage?.fiveHour?.usedPercentage, 18);
    assert.equal(beforeProfile[0].usage?.live, true);

    // Once profile resolves, fallback entry migrates into the email account without duplicating or losing firstSeen/usage.
    const origFirstSeen = beforeProfile[0].firstSeen;
    now += 1000;
    resolveProfile?.({ email: "alice@example.com", organization: "Lab", plan: "Max" });
    await new Promise(res => setTimeout(res, 10));
    const afterProfile = service.state().accounts;
    assert.equal(afterProfile.length, 1);
    assert.equal(afterProfile[0].email, "alice@example.com");
    assert.equal(afterProfile[0].organization, "Lab");
    assert.equal(afterProfile[0].firstSeen, origFirstSeen);
    assert.equal(afterProfile[0].usage?.sevenDay?.usedPercentage, 36);

    // Persists to disk and reloads cleanly.
    await store.flush();
    const reloaded = new ClaudeQuotaStore(dir);
    await reloaded.load();
    const loadedAccounts = reloaded.state().accounts;
    assert.equal(loadedAccounts.length, 1);
    assert.equal(loadedAccounts[0].key, claudeAccountKey({ email: "alice@example.com", organization: "Lab" }));
    assert.equal(loadedAccounts[0].usage?.fiveHour?.usedPercentage, 18);
    assert.equal(loadedAccounts[0].usage?.live, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("buildSidebarQuota orders by addition time (firstSeen), handles 5h+7d vs weekly-only, passed windows, and user selection", () => {
  const now = 1_750_000_000_000;
  const future = Math.floor(now / 1000) + 3600;
  const past = Math.floor(now / 1000) - 60;

  const agyFirst = accountKey({ cli: "agy", email: "first@example.com" });
  const agySecond = accountKey({ cli: "agy", email: "second@example.com" });
  const codexWeeklyOnly = accountKey({ cli: "codex", email: "team@example.com", workspace: "Team" });
  const codexBoth = accountKey({ cli: "codex", email: "personal@example.com" });
  const claudeFirst = claudeAccountKey({ email: "c1@example.com" });
  const claudeSecond = claudeAccountKey({ email: "c2@example.com" });

  const accounts: AccountsState = {
    accounts: [
      // Deliberately out of order in storage to verify sorting strictly by firstSeen ascending.
      {
        key: agySecond, cli: "agy", email: "second@example.com", firstSeen: 2000, lastSeen: 9000,
        usage: {
          at: now - 10_000, machine: '["ssh","gpu-box",null]', live: true,
          groups: {
            gemini: { fiveHour: { usedPercentage: 92, resetsAt: future }, sevenDay: { usedPercentage: 40, resetsAt: future + 86400 } },
            "3p": { fiveHour: { usedPercentage: 10, resetsAt: future }, sevenDay: { usedPercentage: 25, resetsAt: future + 86400 } },
          },
        },
      },
      {
        key: agyFirst, cli: "agy", email: "first@example.com", firstSeen: 1000, lastSeen: 5000,
        usage: {
          at: now - 5000, machine: "local",
          groups: {
            gemini: { fiveHour: { usedPercentage: 9, resetsAt: future }, sevenDay: { usedPercentage: 3, resetsAt: future + 86400 } },
            "3p": { sevenDay: { usedPercentage: 15, resetsAt: future + 86400 } },
          },
        },
      },
      {
        key: codexBoth, cli: "codex", email: "personal@example.com", plan: "plus", firstSeen: 3000, lastSeen: 8000,
        usage: {
          at: now - 2000, machine: "local",
          windows: [
            { label: "5h", minutes: 300, usedPercentage: 25, resetsAt: future },
            { label: "weekly", minutes: 10_080, usedPercentage: 12, resetsAt: future + 86400 },
          ],
        },
      },
      {
        key: codexWeeklyOnly, cli: "codex", email: "team@example.com", workspace: "Team", plan: "team", firstSeen: 1500, lastSeen: 7000,
        usage: {
          at: now - 3000, machine: '["ssh","gpu-box",null]',
          windows: [{ label: "weekly", minutes: 10_080, usedPercentage: 35, resetsAt: future + 86400 }],
        },
      },
    ],
    machines: [
      { key: "local", endpoint: { kind: "local" }, clis: { agy: { route: "account", current: agyFirst, saved: [agySecond], checkedAt: now } } },
      { key: '["ssh","gpu-box",null]', endpoint: { kind: "ssh", host: "gpu-box" }, clis: { codex: { route: "account", current: codexWeeklyOnly, saved: [], checkedAt: now } } },
    ],
    keychainGranted: [],
  };

  const claude: ClaudeQuotaState = {
    accounts: [
      {
        key: claudeSecond, cli: "claude", email: "c2@example.com", machines: ['["ssh","gpu-box",null]'], firstSeen: 5000, lastSeen: 9000,
        usage: { fiveHour: { usedPercentage: 75, resetsAt: future }, sevenDay: { usedPercentage: 50, resetsAt: future + 86400 }, at: now, machine: '["ssh","gpu-box",null]', live: true },
      },
      {
        key: claudeFirst, cli: "claude", email: "c1@example.com", machines: ["local"], firstSeen: 1200, lastSeen: 8000,
        usage: { fiveHour: { usedPercentage: 40, resetsAt: past }, sevenDay: { usedPercentage: 20, resetsAt: future + 86400 }, at: now, machine: "local" },
      },
    ],
  };

  const machineName = (k: string) => (k === "local" ? "本地" : "gpu-box");

  // 1. Default selection picks the FIRST ADDED account (lowest firstSeen) for every CLI.
  const def = buildSidebarQuota(accounts, claude, {}, "gemini", machineName, now);
  assert.deepEqual(def.claude.accounts.map(a => a.key), [claudeFirst, claudeSecond]);
  assert.deepEqual(def.agy.accounts.map(a => a.key), [agyFirst, agySecond]);
  assert.deepEqual(def.codex.accounts.map(a => a.key), [codexWeeklyOnly, codexBoth]);
  assert.equal(def.claude.selected?.key, claudeFirst);
  assert.equal(def.agy.selected?.key, agyFirst);
  assert.equal(def.codex.selected?.key, codexWeeklyOnly);

  // Passed 5h window on claudeFirst is marked passed while 7d remains 80%.
  const claudeParts = compactQuotaParts(def.claude.shownGroup);
  assert.equal(claudeParts.fiveHour?.passed, true);
  assert.equal(claudeParts.fiveHour?.remaining, undefined);
  assert.equal(claudeParts.sevenDay?.remaining, 80);

  // Codex weekly-only account has NO fiveHour -> only weekly remaining (65%)!
  const codexParts = compactQuotaParts(def.codex.shownGroup);
  assert.equal(codexParts.fiveHour, undefined);
  assert.equal(codexParts.sevenDay?.remaining, 65);

  // Agy defaults to Gemini group (91% 5h, 97% 7d).
  const agyParts = compactQuotaParts(def.agy.shownGroup);
  assert.equal(agyParts.fiveHour?.remaining, 91);
  assert.equal(agyParts.sevenDay?.remaining, 97);
  assert.equal(def.agy.activeAgyGroup, "gemini");

  // 2. User-pinned selection switches displayed accounts & Agy group cleanly.
  const pinned = buildSidebarQuota(
    accounts, claude,
    { claude: claudeSecond, agy: agySecond, codex: codexBoth },
    "3p", machineName, now,
  );
  assert.equal(pinned.claude.selected?.key, claudeSecond);
  assert.equal(compactQuotaParts(pinned.claude.shownGroup).fiveHour?.remaining, 25);
  assert.equal(compactQuotaParts(pinned.claude.shownGroup).fiveHour?.level, "warn");
  assert.equal(pinned.agy.selected?.key, agySecond);
  assert.equal(pinned.agy.activeAgyGroup, "3p");
  assert.equal(compactQuotaParts(pinned.agy.shownGroup).fiveHour?.remaining, 90);
  assert.equal(compactQuotaParts(pinned.agy.shownGroup).sevenDay?.remaining, 75);
  assert.equal(pinned.codex.selected?.key, codexBoth);
  assert.equal(compactQuotaParts(pinned.codex.shownGroup).fiveHour?.remaining, 75);
  assert.equal(compactQuotaParts(pinned.codex.shownGroup).sevenDay?.remaining, 88);

  // 3. Stale/removed pinned key falls back to first added account; remainingLevel thresholds match.
  const fallback = buildSidebarQuota(accounts, claude, { codex: "deleted-key" }, "gemini", machineName, now);
  assert.equal(fallback.codex.selected?.key, codexWeeklyOnly);
  assert.equal(remainingLevel(8), "high");
  assert.equal(remainingLevel(25), "warn");
  assert.equal(remainingLevel(50), "mid");
  assert.equal(remainingLevel(85), "low");
});

test("desktop state persists sidebarQuotaAccounts and sidebarAgyQuotaGroup", () => {
  const loaded = loadDesktopState({
    getItem: () => JSON.stringify({
      sidebarQuotaAccounts: { claude: "k1", agy: "k2", codex: "k3" },
      sidebarAgyQuotaGroup: "3p",
    }),
  });
  assert.deepEqual(loaded.sidebarQuotaAccounts, { claude: "k1", agy: "k2", codex: "k3" });
  assert.equal(loaded.sidebarAgyQuotaGroup, "3p");

  const def = loadDesktopState({ getItem: () => null });
  assert.deepEqual(def.sidebarQuotaAccounts, {});
  assert.equal(def.sidebarAgyQuotaGroup, "gemini");
});

test("quotaAgeBucket classifies relative update times accurately across ranges and clock skew", () => {
  const now = 1_750_000_000_000;
  assert.deepEqual(quotaAgeBucket(now + 5_000, now), { kind: "justNow" });
  assert.deepEqual(quotaAgeBucket(now, now), { kind: "justNow" });
  assert.deepEqual(quotaAgeBucket(now - 59_000, now), { kind: "justNow" });
  assert.deepEqual(quotaAgeBucket(now - 60_000, now), { kind: "minutes", count: 1 });
  assert.deepEqual(quotaAgeBucket(now - 59 * 60_000, now), { kind: "minutes", count: 59 });
  assert.deepEqual(quotaAgeBucket(now - 60 * 60_000, now), { kind: "hours", count: 1 });
  assert.deepEqual(quotaAgeBucket(now - 23 * 3600_000, now), { kind: "hours", count: 23 });
  assert.deepEqual(quotaAgeBucket(now - 24 * 3600_000, now), { kind: "days", count: 1 });
  assert.deepEqual(quotaAgeBucket(now - 75 * 3600_000, now), { kind: "days", count: 3 });
});

test("unchanged live usage keeps its time without polling a missing account profile or rewriting the store each frame", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "lectern-quota-idle-"));
  let now = 1_700_000_000_000, checks = 0;
  const store = new ClaudeQuotaStore(dir);
  try {
    const service = new ClaudeQuotaService({ store, now: () => now, emit: () => {},
      readProfile: async () => { checks++; return undefined; } });
    const local = { kind: "local" as const };
    const sample = (percent: number) => service.observe({ workspaceId: "w", sessionId: "s", paneId: "%0",
      statusLineManaged: true, statusLine: { fiveHour: { usedPercentage: percent } } }, local);
    sample(20);
    await new Promise<void>(resolve => setImmediate(resolve));
    await store.flush();
    for (let i = 0; i < 100; i++) { now += 250; sample(20); }
    assert.equal(checks, 1);
    assert.equal(service.state().accounts[0].usage?.at, now);
    assert.equal(service.state().accounts[0].usage?.live, true);
    assert.equal((store as any).timer, undefined, "no duplicate write scheduled");
    sample(21);
    assert.equal(service.state().accounts[0].usage?.fiveHour?.usedPercentage, 21);
    assert.ok((store as any).timer, "a changed value is saved promptly");
    await service.refresh([local]);
    assert.equal(checks, 2, "manual refresh bypasses the retry interval");
    now += 125_000;
    assert.equal(service.state().accounts[0].usage?.live, false);
    sample(21);
    assert.equal(checks, 3);
    assert.equal(service.state().accounts[0].usage?.live, true);
  } finally {
    await store.flush();
    await rm(dir, { recursive: true, force: true });
  }
});
