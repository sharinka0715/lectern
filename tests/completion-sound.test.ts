import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  COMPLETION_SOUND_URLS,
  completionFolders,
  CompletionSoundTracker,
  soundPhaseOf,
  type CompletionTrackInput,
} from "../src/renderer/completion-sound";
import { backgroundCounts, countsSummary } from "../src/core/background-work";
import { paneNavigationStatus } from "../src/backend/session-status";
import { sessionSidebarState } from "../src/renderer/sidebar-status";
import { snapshotCompletionMeta } from "../src/shared/completion-meta";
import type { SessionActivity } from "../src/shared/activity";
import type { SessionSnapshot } from "../src/shared/types";
import { defaultAppearance, loadDesktopState } from "../src/renderer/desktop-state";
import { SETTING_ITEMS } from "../src/renderer/settings-catalog";

function item(
  key: string,
  cli: "claude" | "agy" | "codex",
  state: CompletionTrackInput["state"],
  extra: Partial<Omit<CompletionTrackInput, "key" | "cli" | "state">> = {},
): CompletionTrackInput {
  return { key, cli, state, ...extra };
}

const working = (): CompletionTrackInput["state"] => ({ kind: "working", dot: "working", live: true });
const sleeping = (): CompletionTrackInput["state"] => ({ kind: "working", dot: "sleeping", live: true, sleeping: true });
const waiting = (): CompletionTrackInput["state"] => ({ kind: "waiting", dot: "waiting", live: true });
const background = (): CompletionTrackInput["state"] => ({ kind: "idle", dot: "background", live: true, background: true });
const idle = (): CompletionTrackInput["state"] => ({ kind: "idle", dot: "idle", live: true });
const history = (): CompletionTrackInput["state"] => ({ kind: "history", live: false });
const loading = (): CompletionTrackInput["state"] => ({ kind: "idle", live: true, loading: true });

test("completion sound defaults off and persists via desktop state", () => {
  assert.equal(defaultAppearance.completionSound, false);
  const empty = loadDesktopState({ getItem: () => null });
  assert.equal(empty.completionSound, false);
  const enabled = loadDesktopState({ getItem: () => JSON.stringify({ completionSound: true }) });
  assert.equal(enabled.completionSound, true);
  const meta = SETTING_ITEMS.find(entry => entry.id === "completionSound");
  assert.ok(meta, "completionSound registered in settings catalog");
  assert.equal(meta.common, true);
  assert.equal(meta.isModified?.(empty), false);
  assert.equal(meta.isModified?.(enabled), true);
});

test("distinct WAV assets exist and are valid RIFF/WAVE files for all three harnesses", () => {
  const dir = path.resolve("src/renderer/assets/sounds");
  const files = {
    claude: "claude-complete.wav",
    agy: "agy-complete.wav",
    codex: "codex-complete.wav",
  } as const;
  const buffers = new Map<string, Buffer>();
  for (const [cli, file] of Object.entries(files)) {
    assert.ok(COMPLETION_SOUND_URLS[cli as keyof typeof files].endsWith(file));
    const buf = readFileSync(path.join(dir, file));
    assert.equal(buf.subarray(0, 4).toString("ascii"), "RIFF", `${file} has RIFF header`);
    assert.equal(buf.subarray(8, 12).toString("ascii"), "WAVE", `${file} has WAVE header`);
    assert.ok(buf.byteLength > 20_000, `${file} has real audio data`);
    buffers.set(cli, buf);
  }
  assert.notEqual(buffers.get("claude")!.compare(buffers.get("agy")!), 0);
  assert.notEqual(buffers.get("claude")!.compare(buffers.get("codex")!), 0);
  assert.notEqual(buffers.get("agy")!.compare(buffers.get("codex")!), 0);
});

test("triggers per-CLI sound only when reply completely finishes without background tasks", () => {
  const tracker = new CompletionSoundTracker();

  // Initial seed never plays sound, even for already-idle sessions.
  assert.deepEqual(tracker.observe([
    item("w1\ns1", "claude", idle(), { progress: { inode: "i1", offset: 1000 } }),
    item("w2\ns2", "agy", working(), { progress: { inode: "i2", offset: 1000 } }),
    item("w3\ns3", "codex", working(), { progress: { inode: "i3", offset: 1000 } }),
  ], { enabled: true, ready: true, now: 1000 }), []);

  // Claude starts working, Agy finishes with NO background tasks, Codex finishes WITH background tasks still running.
  assert.deepEqual(tracker.observe([
    item("w1\ns1", "claude", working(), { progress: { inode: "i1", offset: 1000 } }),
    item("w2\ns2", "agy", idle(), { progress: { inode: "i2", offset: 2000, completedThrough: 2000 } }),
    item("w3\ns3", "codex", background(), { progress: { inode: "i3", offset: 2000, completedThrough: 2000 } }),
  ], { enabled: true, ready: true, now: 2000 }), [{ key: "w2\ns2", cli: "agy", position: { inode: "i2", offset: 2000 } }]);

  // Claude finishes cleanly; Codex background clears without a new reply (no chime yet!).
  assert.deepEqual(tracker.observe([
    item("w1\ns1", "claude", idle(), { progress: { inode: "i1", offset: 2200, completedThrough: 2200 } }),
    item("w2\ns2", "agy", idle(), { progress: { inode: "i2", offset: 2000, completedThrough: 2000 } }),
    item("w3\ns3", "codex", idle(), { progress: { inode: "i3", offset: 2000, completedThrough: 2000 } }),
  ], { enabled: true, ready: true, now: 3000 }), [{ key: "w1\ns1", cli: "claude", position: { inode: "i1", offset: 2200 } }]);

  // Codex wakes up to write final reply, then finishes with no background tasks -> chimes codex.
  assert.deepEqual(tracker.observe([
    item("w1\ns1", "claude", idle(), { progress: { inode: "i1", offset: 2200 } }),
    item("w2\ns2", "agy", idle(), { progress: { inode: "i2", offset: 2000 } }),
    item("w3\ns3", "codex", working(), { progress: { inode: "i3", offset: 2000 } }),
  ], { enabled: true, ready: true, now: 4000 }), []);
  assert.deepEqual(tracker.observe([
    item("w1\ns1", "claude", idle(), { progress: { inode: "i1", offset: 2200 } }),
    item("w2\ns2", "agy", idle(), { progress: { inode: "i2", offset: 2000 } }),
    item("w3\ns3", "codex", idle(), { progress: { inode: "i3", offset: 3200, completedThrough: 3200 } }),
  ], { enabled: true, ready: true, now: 5000 }), [{ key: "w3\ns3", cli: "codex", position: { inode: "i3", offset: 3200 } }]);
});

test("suppresses sound when disabled, interrupted, sleeping, waiting, or resuming history", () => {
  const tracker = new CompletionSoundTracker();
  assert.equal(soundPhaseOf(sleeping()), "sleeping");
  assert.equal(soundPhaseOf(background()), "background");

  // Seed while disabled.
  tracker.observe([
    item("w1\ns1", "claude", working()),
    item("w2\ns2", "codex", sleeping()),
    item("w3\ns3", "agy", history()),
    item("w4\ns4", "claude", waiting()),
  ], { enabled: false, ready: true, now: 1000 });

  // Finishes while disabled -> stays silent; toggling enabled right after must not replay it.
  assert.deepEqual(tracker.observe([
    item("w1\ns1", "claude", idle()),
    item("w2\ns2", "codex", sleeping()),
    item("w3\ns3", "agy", loading()),
    item("w4\ns4", "claude", waiting()),
  ], { enabled: false, ready: true, now: 2000 }), []);
  assert.deepEqual(tracker.observe([
    item("w1\ns1", "claude", idle()),
    item("w2\ns2", "codex", idle()), // sleeping -> idle (cancelled sleep, no reply)
    item("w3\ns3", "agy", idle()), // history -> loading -> idle (resumed saved chat)
    item("w4\ns4", "claude", idle()), // waiting -> idle (Esc dismissed permission)
  ], { enabled: true, ready: true, now: 3000 }), []);

  // User interrupts an active reply with Esc -> no chime.
  tracker.observe([item("w1\ns1", "claude", working())], { enabled: true, ready: true, now: 4000 });
  assert.deepEqual(tracker.observe([
    item("w1\ns1", "claude", idle(), { interrupted: true }),
  ], { enabled: true, ready: true, now: 5000 }), []);
});

test("preserves working across transient loading and deduplicates lagged discovery catch-up", () => {
  const tracker = new CompletionSoundTracker();
  tracker.observe([
    item("w1\ns1", "claude", working(), { progress: { inode: "i1", offset: 1000, completedThrough: 1000 } }),
  ], { enabled: true, ready: true, now: 1000 });

  // Switching tab briefly puts session into loading/connecting, then idle arrives -> chimes once with transcript position.
  assert.deepEqual(tracker.observe([
    item("w1\ns1", "claude", loading()),
  ], { enabled: true, ready: true, now: 1200 }), []);
  assert.deepEqual(tracker.observe([
    item("w1\ns1", "claude", idle(), { hasSnapshot: true, replyKey: "a2:10:abc:0:", transcriptPosition: { inode: "i1", offset: 2500 }, completedReplyOffset: 2500 }),
  ], { enabled: true, ready: true, now: 1500 }), [{ key: "w1\ns1", cli: "claude", position: { inode: "i1", offset: 2500 } }]);

  // Discovery catches up 2s later with completedThrough: 2500 -> must NOT double-chime.
  assert.deepEqual(tracker.observe([
    item("w1\ns1", "claude", idle(), { progress: { inode: "i1", offset: 2500, completedThrough: 2500 } }),
  ], { enabled: true, ready: true, now: 3500 }), []);

  // A fast reply finishes completely between two discovery polls (idle -> idle, completedThrough advances) -> chimes!
  assert.deepEqual(tracker.observe([
    item("w1\ns1", "claude", idle(), { progress: { inode: "i1", offset: 4200, completedThrough: 4200 } }),
  ], { enabled: true, ready: true, now: 25_000 }), [{ key: "w1\ns1", cli: "claude", position: { inode: "i1", offset: 4200 } }]);

  // Fast reply that leaves a background task running -> suppressed even though completedThrough advanced.
  assert.deepEqual(tracker.observe([
    item("w1\ns1", "claude", background(), { progress: { inode: "i1", offset: 5200, completedThrough: 5200 } }),
  ], { enabled: true, ready: true, now: 45_000 }), []);
});

test("switching into an already-completed session never chimes even with stale working state or cached completedThrough", () => {
  const tracker = new CompletionSoundTracker();

  // Initial discovery sees already-completed idle session B with EOF 50000 (completedThrough undefined)
  // and session C with stale discovery status "working".
  assert.deepEqual(tracker.observe([
    item("w1\nsB", "agy", idle(), { progress: { inode: "iB", offset: 50_000 } }),
    item("w1\nsC", "codex", working(), { progress: { inode: "iC", offset: 30_000 } }),
  ], { enabled: true, ready: true, now: 1000 }), []);

  // User switches to B (settling) and then discovery replays cached completedThrough=50000 after readTreeSession -> silent!
  assert.deepEqual(tracker.observe([
    item("w1\nsB", "agy", idle(), { progress: { inode: "iB", offset: 50_000 }, transcriptPosition: { inode: "iB", offset: 50_000 }, suppressTransition: true }),
    item("w1\nsC", "codex", idle(), { progress: { inode: "iC", offset: 30_000 }, transcriptPosition: { inode: "iC", offset: 30_000 }, suppressTransition: true }),
  ], { enabled: true, ready: true, now: 2000 }), []);
  assert.deepEqual(tracker.observe([
    item("w1\nsB", "agy", idle(), { progress: { inode: "iB", offset: 50_000, completedThrough: 50_000 } }),
    item("w1\nsC", "codex", idle(), { progress: { inode: "iC", offset: 30_000, completedThrough: 30_000 } }),
  ], { enabled: true, ready: true, now: 4000 }), []);

  // Later, a genuinely NEW reply finishes in background session B (live completedReplyOffset advances past 50000) -> chimes once with position!
  assert.deepEqual(tracker.observe([
    item("w1\nsB", "agy", idle(), {
      progress: { inode: "iB", offset: 50_000 },
      transcriptPosition: { inode: "iB", offset: 54_000 },
      completedReplyOffset: 54_000,
    }),
  ], { enabled: true, ready: true, now: 30_000 }), [{ key: "w1\nsB", cli: "agy", position: { inode: "iB", offset: 54_000 } }]);

  // Discovery catches up with completedThrough=54000 -> deduplicated, no second chime.
  assert.deepEqual(tracker.observe([
    item("w1\nsB", "agy", idle(), { progress: { inode: "iB", offset: 54_000, completedThrough: 54_000 } }),
  ], { enabled: true, ready: true, now: 35_000 }), []);
});

test("all background task kinds across Claude, Agy and Codex suppress chimes, and cancelling them never false-chimes", () => {
  const act = (id: string, kind: SessionActivity["kind"], extra: Partial<SessionActivity> = {}): SessionActivity =>
    ({ id, kind, status: "running", title: id, background: true, events: [], ...extra });
  const cases: { name: string; cli: "claude" | "agy" | "codex"; counts: ReturnType<typeof backgroundCounts> }[] = [
    { name: "agy schedule with screen.tasks=1", cli: "agy", counts: backgroundCounts([act("s1", "schedule")], undefined, "shell", undefined, true, 1) },
    { name: "agy schedule with screen.tasks=0 (no shell)", cli: "agy", counts: backgroundCounts([act("s1", "schedule")], undefined, "idle", undefined, true, 0) },
    { name: "agy shell", cli: "agy", counts: backgroundCounts([act("sh1", "shell")], undefined, "shell", undefined, true, 1) },
    { name: "agy subagent via listing", cli: "agy", counts: backgroundCounts([act("ag1", "agent")], undefined, "idle", undefined, true, 0) },
    { name: "agy subagent via screen fallback", cli: "agy", counts: backgroundCounts([], undefined, "idle", undefined, true, 0, 1) },
    { name: "claude shell", cli: "claude", counts: backgroundCounts([act("sh1", "shell")], undefined, "shell") },
    { name: "claude subagent", cli: "claude", counts: backgroundCounts([act("ag1", "agent")], undefined, "busy", undefined, true) },
    { name: "claude monitor (native idle)", cli: "claude", counts: backgroundCounts([act("m1", "monitor", { background: undefined })], undefined, "idle") },
    { name: "claude workflow", cli: "claude", counts: backgroundCounts([], { agents: 0, workflows: 1 }, "busy") },
    { name: "codex shell", cli: "codex", counts: backgroundCounts([act("sh1", "shell")], undefined, "shell", undefined, true, 1) },
    { name: "codex subagent", cli: "codex", counts: backgroundCounts([act("ag1", "agent")], undefined, "idle", undefined, true, 0) },
  ];
  for (const tc of cases) {
    const summary = countsSummary(tc.counts);
    assert.ok(summary, `${tc.name} must produce background summary`);
    const tracker = new CompletionSoundTracker();
    const bgState = sessionSidebarState(
      { id: "s1", title: "t", mapping: "exact", paneId: "%1", status: "idle" },
      { snapshot: { paneId: "%1", status: "idle", navigationStatus: "idle", background: summary, backgroundWork: tc.counts, at: 2000 }, agent: tc.cli === "claude" ? undefined : tc.cli },
    );
    assert.equal(bgState.background, true, `${tc.name} sidebar state must be background`);
    // Turn 1 finishes while background work is active -> silent.
    tracker.observe([item("w\ns1", tc.cli, working(), { transcriptPosition: { inode: "i1", offset: 1000 } })], { enabled: true, ready: true, now: 1000 });
    assert.deepEqual(tracker.observe([
      item("w\ns1", tc.cli, bgState, { transcriptPosition: { inode: "i1", offset: 2000 }, progress: { inode: "i1", offset: 2000, completedThrough: 2000 } }),
    ], { enabled: true, ready: true, now: 2000 }), [], `${tc.name}: Turn 1 with background work must not chime`);
    // Turn 2 finishes while background work is still active -> still silent.
    tracker.observe([item("w\ns1", tc.cli, working(), { transcriptPosition: { inode: "i1", offset: 2500 } })], { enabled: true, ready: true, now: 3000 });
    assert.deepEqual(tracker.observe([
      item("w\ns1", tc.cli, bgState, { transcriptPosition: { inode: "i1", offset: 3000 }, progress: { inode: "i1", offset: 3000, completedThrough: 3000 } }),
    ], { enabled: true, ready: true, now: 4000 }), [], `${tc.name}: Turn 2 with background work must not chime`);
    // Background task cancelled/ended with NO new reply (same offset 3000) -> must NOT false-chime!
    assert.deepEqual(tracker.observe([
      item("w\ns1", tc.cli, idle(), { transcriptPosition: { inode: "i1", offset: 3000 }, completedReplyOffset: 3000, progress: { inode: "i1", offset: 3000, completedThrough: 3000 } }),
    ], { enabled: true, ready: true, now: 5000 }), [], `${tc.name}: background clearing without new reply must not false-chime`);
    // Background task wakes the model and a brand-new reply finishes (offset 4200), even if background lingers for 1 poll -> chimes once!
    tracker.observe([item("w\ns1", tc.cli, bgState, { transcriptPosition: { inode: "i1", offset: 3000 } })], { enabled: true, ready: true, now: 6000 });
    assert.deepEqual(tracker.observe([
      item("w\ns1", tc.cli, bgState, { transcriptPosition: { inode: "i1", offset: 4200 }, progress: { inode: "i1", offset: 4200, completedThrough: 4200 } }),
    ], { enabled: true, ready: true, now: 6500 }), [], `${tc.name}: lingering background poll must stay silent`);
    assert.deepEqual(tracker.observe([
      item("w\ns1", tc.cli, idle(), { transcriptPosition: { inode: "i1", offset: 4200 }, completedReplyOffset: 4200, progress: { inode: "i1", offset: 4200, completedThrough: 4200 } }),
    ], { enabled: true, ready: true, now: 7000 }), [{ key: "w\ns1", cli: tc.cli, position: { inode: "i1", offset: 4200 } }], `${tc.name}: wakeup reply must chime once background clears`);
  }
  // Claude discovery fallback: footer monitor / background task indicator suppresses chime even when native presence says idle.
  const rule = "─".repeat(80);
  const monNav = paneNavigationStatus(
    { id: "%1", active: true, dead: false, native: { sessionId: "11111111-1111-1111-1111-111111111111", procStart: "1", status: "idle" } },
    { screen: `${rule}\n❯ \n${rule}\n  ⏵⏵ accept edits on · 1 monitor · ← for agents · ↓ to manage\n` },
  );
  assert.equal(monNav.status, "idle");
  assert.equal(monNav.background, "1 个监控仍在运行");
});

test("rewind, active /goal loops, compact, clear, stop-restored, and non-reply actions never chime; goal met/paused does", () => {
  const mkSnap = (patch: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
    workspaceId: "w1", sessionId: "s1", paneId: "%1", status: "idle", screen: "",
    transcriptPosition: { inode: "i1", offset: 2000 },
    messages: [
      { id: "u1", role: "user", text: "hi", tools: [], source: "jsonl", status: "complete" },
      { id: "a1", role: "assistant", text: "first reply", tools: [], source: "jsonl", status: "complete" },
    ],
    ...patch,
  });
  const fromSnap = (snap: SessionSnapshot, extra: Partial<CompletionTrackInput> = {}): CompletionTrackInput => {
    const meta = snapshotCompletionMeta(snap);
    return item("w1\ns1", "claude", snap.status === "working" ? working() : snap.status === "waiting" ? waiting() : snap.paneId ? idle() : history(), {
      paneId: snap.paneId,
      hasSnapshot: true,
      transcriptPosition: snap.transcriptPosition,
      completedReplyOffset: meta.completedReplyOffset,
      interrupted: meta.interrupted,
      goalActive: meta.goalActive,
      goalNeedsAttention: meta.goalNeedsAttention,
      nonReplyIdle: meta.nonReplyIdle,
      replyKey: meta.replyKey,
      knownReplyKeys: meta.knownReplyKeys,
      ...extra,
    });
  };

  // 1. Rewind back to earlier reply (restoredDraft + new offset/inode/reset) must NEVER chime.
  const tracker = new CompletionSoundTracker();
  const turn1 = mkSnap();
  const turn2 = mkSnap({
    transcriptPosition: { inode: "i1", offset: 4000 },
    messages: [
      ...turn1.messages,
      { id: "u2", role: "user", text: "second", tools: [], source: "jsonl", status: "complete" },
      { id: "a2", role: "assistant", text: "second reply", tools: [], source: "jsonl", status: "complete" },
    ],
  });
  tracker.observe([fromSnap(turn1)], { enabled: true, ready: true, now: 1000 });
  tracker.observe([fromSnap(mkSnap({ status: "working" }))], { enabled: true, ready: true, now: 2000 });
  assert.equal(tracker.observe([fromSnap(turn2)], { enabled: true, ready: true, now: 3000 }).length, 1, "normal reply chimes");
  // Rewind opens picker (waiting), runs rewind (working), lands on turn1 with restoredDraft + bumped offset or rotated inode.
  tracker.observe([fromSnap(mkSnap({ status: "waiting", turnControls: { running: false, canStop: false, queued: [], rewind: { stage: "checkpoint", signature: "x", focused: 0, rows: [] } } }))], { enabled: true, ready: true, now: 20_000 });
  assert.deepEqual(tracker.observe([fromSnap(mkSnap({
    transcriptPosition: { inode: "i2", offset: 4500 },
    turnControls: { running: false, canStop: false, queued: [], restoredDraft: "second" },
  }), { progress: { inode: "i2", offset: 4500, completedThrough: 4500, reset: true } })], { enabled: true, ready: true, now: 21_000 }), [], "rewind must not chime");
  // Clearing restoredDraft without sending a new reply stays silent too.
  assert.deepEqual(tracker.observe([fromSnap(mkSnap({ transcriptPosition: { inode: "i2", offset: 4500 } }))], { enabled: true, ready: true, now: 22_000 }), [], "clearing restored draft must not chime");

  // 2. Non-reply transitions: /compact, stop-with-restoredDraft, /clear, model switch -> all silent!
  tracker.observe([fromSnap(mkSnap({ status: "working", turnControls: { running: true, canStop: true, queued: [], compacting: true } }))], { enabled: true, ready: true, now: 30_000 });
  assert.deepEqual(tracker.observe([fromSnap(mkSnap({ lastCompact: { id: "c1", trigger: "manual" }, transcriptPosition: { inode: "i2", offset: 5000 } }))], { enabled: true, ready: true, now: 31_000 }), [], "/compact must not chime");
  tracker.observe([fromSnap(mkSnap({ status: "working" }))], { enabled: true, ready: true, now: 35_000 });
  assert.deepEqual(tracker.observe([fromSnap(mkSnap({ turnControls: { running: false, canStop: false, queued: [], restoredDraft: "aborted" } }))], { enabled: true, ready: true, now: 36_000 }), [], "stop restoring prompt must not chime");
  tracker.observe([fromSnap(mkSnap({ status: "working" }))], { enabled: true, ready: true, now: 40_000 });
  assert.deepEqual(tracker.observe([fromSnap(mkSnap({ messages: [], transcriptPosition: { inode: "i3", offset: 100 } }))], { enabled: true, ready: true, now: 41_000 }), [], "/clear must not chime");
  tracker.observe([fromSnap(mkSnap({ status: "working", settingBusy: true }))], { enabled: true, ready: true, now: 45_000 });
  assert.deepEqual(tracker.observe([fromSnap(mkSnap({ settingBusy: false }))], { enabled: true, ready: true, now: 46_000 }), [], "model/effort switch must not chime");

  // 3. /goal active loop stays silent across continuations, chimes ONLY on met/paused/failed, never on manual /goal clear.
  const goalTracker = new CompletionSoundTracker();
  goalTracker.observe([fromSnap(turn1)], { enabled: true, ready: true, now: 1000 });
  for (const phase of ["set", "not-met", "checking", "deferred", "retrying"] as const) {
    const snap = mkSnap({
      transcriptPosition: { inode: "i1", offset: 6000 },
      goal: { status: "active", phase, condition: "all tests pass", checks: 1, source: "transcript" },
      messages: [...turn1.messages, { id: `g-${phase}`, role: "assistant", text: `step ${phase}`, tools: [], source: "jsonl", status: "complete" }],
    });
    assert.deepEqual(goalTracker.observe([fromSnap(snap)], { enabled: true, ready: true, now: 2000 }), [], `/goal active (${phase}) must not chime`);
  }
  // Goal reaches met -> chimes once!
  const goalMet = mkSnap({
    transcriptPosition: { inode: "i1", offset: 7000 },
    goal: { status: "met", condition: "all tests pass", checks: 2, source: "transcript" },
    messages: [...turn1.messages, { id: "g-final", role: "assistant", text: "All green!", tools: [], source: "jsonl", status: "complete" }],
  });
  assert.equal(goalTracker.observe([fromSnap(goalMet)], { enabled: true, ready: true, now: 3000 }).length, 1, "/goal met must chime once");
  // Next active goal paused -> chimes once to ask user to intervene!
  const goalActive2 = mkSnap({
    transcriptPosition: { inode: "i1", offset: 7500 },
    goal: { status: "active", phase: "set", condition: "deploy", checks: 0, source: "transcript" },
    messages: [...goalMet.messages, { id: "g-pause", role: "assistant", text: "Need credentials", tools: [], source: "jsonl", status: "complete" }],
  });
  assert.deepEqual(goalTracker.observe([fromSnap(goalActive2)], { enabled: true, ready: true, now: 20_000 }), []);
  assert.equal(goalTracker.observe([fromSnap({
    ...goalActive2,
    goal: { status: "active", phase: "paused", condition: "deploy", checks: 0, source: "transcript" },
  })], { enabled: true, ready: true, now: 21_000 }).length, 1, "/goal paused must chime once");
  // Active goal manually cleared (/goal clear) -> silent!
  const goalActive3 = mkSnap({
    transcriptPosition: { inode: "i1", offset: 8000 },
    goal: { status: "active", phase: "set", condition: "cancel me", checks: 0, source: "transcript" },
    messages: [...goalActive2.messages],
  });
  goalTracker.observe([fromSnap(goalActive3)], { enabled: true, ready: true, now: 40_000 });
  assert.deepEqual(goalTracker.observe([fromSnap({
    ...goalActive3,
    goal: { status: "cleared", condition: "cancel me", checks: 0, source: "transcript" },
  })], { enabled: true, ready: true, now: 41_000 }), [], "/goal clear must not chime");
  // Discovery-only Claude screen with active /goal indicator suppresses chimes too.
  const rule = "─".repeat(80);
  const goalNav = paneNavigationStatus(
    { id: "%1", active: true, dead: false, native: { sessionId: "11111111-1111-1111-1111-111111111111", procStart: "1", status: "idle" } },
    { screen: `◎ /goal active (12s)\n${rule}\n❯ \n${rule}\n` },
  );
  assert.equal(goalNav.goalActive, true);
});

test("resuming history (same window, cross-window, discovery-only), new-chat boot, fork, relaunch, and bind never chime", () => {
  const mkSnap = (patch: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
    workspaceId: "w1", sessionId: "s1", paneId: "%1", status: "idle", screen: "",
    transcriptPosition: { inode: "i1", offset: 12_000 },
    messages: [
      { id: "u1", role: "user", text: "yesterday", tools: [], source: "jsonl", status: "complete" },
      { id: "a1", role: "assistant", text: "old reply 1", tools: [], source: "jsonl", status: "complete" },
      { id: "u2", role: "user", text: "followup", tools: [], source: "jsonl", status: "complete" },
      { id: "a2", role: "assistant", text: "old reply 2", tools: [], source: "jsonl", status: "complete" },
    ],
    ...patch,
  });
  const snapInput = (key: string, cli: "claude" | "agy" | "codex", snap: SessionSnapshot, extra: Partial<CompletionTrackInput> = {}): CompletionTrackInput => {
    const meta = snapshotCompletionMeta(snap);
    const st = snap.status === "working" ? working() : snap.status === "waiting" ? waiting() : snap.paneId ? idle() : history();
    return item(key, cli, st, {
      paneId: snap.paneId, hasSnapshot: true, transcriptPosition: snap.transcriptPosition,
      completedReplyOffset: meta.completedReplyOffset, interrupted: meta.interrupted,
      goalActive: meta.goalActive, goalNeedsAttention: meta.goalNeedsAttention,
      nonReplyIdle: meta.nonReplyIdle, replyKey: meta.replyKey, knownReplyKeys: meta.knownReplyKeys,
      ...extra,
    });
  };

  // 1. Same-window resume: seeded in sidebar history -> opened history -> clicked Resume (paneId appears, boots working -> idle, even with +200B system record).
  const t1 = new CompletionSoundTracker();
  t1.observe([item("w1\ns1", "claude", history(), { progress: { inode: "i1", offset: 12_000 } })], { enabled: true, ready: true, now: 1000 });
  assert.deepEqual(t1.observe([snapInput("w1\ns1", "claude", mkSnap({ paneId: undefined }))], { enabled: true, ready: true, now: 2000 }), []);
  assert.deepEqual(t1.observe([snapInput("w1\ns1", "claude", mkSnap({ paneId: "%42", status: "working" }))], { enabled: true, ready: true, now: 3000 }), []);
  assert.deepEqual(t1.observe([snapInput("w1\ns1", "claude", mkSnap({ paneId: "%42", status: "idle", transcriptPosition: { inode: "i1", offset: 12_200 } }))], { enabled: true, ready: true, now: 4000 }), [], "same-window resume boot must never chime");
  // Next genuine turn in the resumed chat DOES chime once!
  t1.observe([snapInput("w1\ns1", "claude", mkSnap({ paneId: "%42", status: "working", transcriptPosition: { inode: "i1", offset: 12_300 } }))], { enabled: true, ready: true, now: 10_000 });
  assert.equal(t1.observe([snapInput("w1\ns1", "claude", mkSnap({
    paneId: "%42", status: "idle", transcriptPosition: { inode: "i1", offset: 14_500 },
    messages: [...mkSnap().messages, { id: "u3", role: "user", text: "new", tools: [], source: "jsonl", status: "complete" }, { id: "a3", role: "assistant", text: "fresh reply", tools: [], source: "jsonl", status: "complete" }],
  }))], { enabled: true, ready: true, now: 12_000 }).length, 1, "real reply after resume chimes once");

  // 2. Cross-window resume: Window 1 never opened history, Window 2 resumes -> Window 1 sees paneId attach working -> idle with old reply -> SILENT!
  const t2 = new CompletionSoundTracker();
  t2.observe([item("w1\ns2", "agy", history(), { progress: { inode: "i2", offset: 8000 } })], { enabled: true, ready: true, now: 1000 });
  assert.deepEqual(t2.observe([snapInput("w1\ns2", "agy", mkSnap({ sessionId: "s2", paneId: "%77", status: "working", transcriptPosition: { inode: "i2", offset: 8000 } }))], { enabled: true, ready: true, now: 2000 }), []);
  assert.deepEqual(t2.observe([snapInput("w1\ns2", "agy", mkSnap({ sessionId: "s2", paneId: "%77", status: "idle", transcriptPosition: { inode: "i2", offset: 8000 } }))], { enabled: true, ready: true, now: 3000 }), [], "cross-window resume must never chime");

  // 3. Discovery-only resume & non-reply working->idle flicker (no progressAdvanced) -> SILENT!
  const t3 = new CompletionSoundTracker();
  t3.observe([item("w1\ns3", "codex", history(), { progress: { inode: "i3", offset: 5000 } })], { enabled: true, ready: true, now: 1000 });
  t3.observe([item("w1\ns3", "codex", working(), { paneId: "%88", progress: { inode: "i3", offset: 5000 } })], { enabled: true, ready: true, now: 2000 });
  assert.deepEqual(t3.observe([item("w1\ns3", "codex", idle(), { paneId: "%88", progress: { inode: "i3", offset: 5100 } })], { enabled: true, ready: true, now: 3000 }), [], "discovery-only resume must not chime");
  // Existing live discovery-only pane runs /compact, /rewind, /btw, or Esc interrupt (working -> idle with no completedThrough advance) -> SILENT!
  t3.observe([item("w1\ns3", "codex", working(), { paneId: "%88", progress: { inode: "i3", offset: 5100 } })], { enabled: true, ready: true, now: 10_000 });
  assert.deepEqual(t3.observe([item("w1\ns3", "codex", idle(), { paneId: "%88", progress: { inode: "i3", offset: 5300 } })], { enabled: true, ready: true, now: 11_000 }), [], "discovery-only non-reply working->idle must not chime");
});

test("new empty chat boot, relaunch, fork, pre-launch rewind, bare taskNotifications, and preview messages never false-chime", () => {
  const snapInput = (key: string, cli: "claude" | "agy" | "codex", snap: SessionSnapshot, extra: Partial<CompletionTrackInput> = {}): CompletionTrackInput => {
    const meta = snapshotCompletionMeta(snap);
    const st = snap.status === "working" ? working() : snap.background ? background() : snap.paneId ? idle() : history();
    return item(key, cli, st, {
      paneId: snap.paneId, hasSnapshot: true, transcriptPosition: snap.transcriptPosition,
      completedReplyOffset: meta.completedReplyOffset, interrupted: meta.interrupted,
      nonReplyIdle: meta.nonReplyIdle, replyKey: meta.replyKey, knownReplyKeys: meta.knownReplyKeys,
      ...extra,
    });
  };
  const base: SessionSnapshot = {
    workspaceId: "w1", sessionId: "s1", paneId: "%1", status: "idle", screen: "",
    transcriptPosition: { inode: "i1", offset: 4000 },
    messages: [
      { id: "u1", role: "user", text: "t1", tools: [], source: "jsonl", status: "complete" },
      { id: "a1", role: "assistant", text: "reply 1", tools: [], source: "jsonl", status: "complete" },
      { id: "u2", role: "user", text: "t2", tools: [], source: "jsonl", status: "complete" },
      { id: "a2", role: "assistant", text: "reply 2", tools: [], source: "jsonl", status: "complete" },
    ],
  };

  // 1. New empty chat: boot (0 msgs) is silent; provisional preview is silent; first persisted reply chimes once!
  const tNew = new CompletionSoundTracker();
  tNew.observe([snapInput("w1\nnew", "agy", { ...base, sessionId: "new", paneId: "%10", status: "working", messages: [], transcriptPosition: undefined })], { enabled: true, ready: true, now: 1000 });
  assert.deepEqual(tNew.observe([snapInput("w1\nnew", "agy", { ...base, sessionId: "new", paneId: "%10", status: "idle", messages: [], transcriptPosition: undefined })], { enabled: true, ready: true, now: 2000 }), [], "empty chat boot must not chime");
  tNew.observe([snapInput("w1\nnew", "agy", { ...base, sessionId: "new", paneId: "%10", status: "working", messages: [{ id: "u1", role: "user", text: "hi", tools: [], source: "jsonl", status: "complete" }] })], { enabled: true, ready: true, now: 3000 });
  assert.deepEqual(tNew.observe([snapInput("w1\nnew", "agy", { ...base, sessionId: "new", paneId: "%10", status: "idle", messages: [{ id: "p1", role: "assistant", text: "partial", tools: [], source: "preview", status: "complete" }] })], { enabled: true, ready: true, now: 3500 }), [], "preview-only message must not chime");
  tNew.observe([snapInput("w1\nnew", "agy", { ...base, sessionId: "new", paneId: "%10", status: "working", messages: [{ id: "u1", role: "user", text: "hi", tools: [], source: "jsonl", status: "complete" }] })], { enabled: true, ready: true, now: 3600 });
  assert.equal(tNew.observe([snapInput("w1\nnew", "agy", { ...base, sessionId: "new", paneId: "%10", status: "idle", messages: base.messages.slice(0, 2), transcriptPosition: { inode: "in", offset: 1500 } })], { enabled: true, ready: true, now: 4000 }).length, 1, "first real reply chimes once");

  // 2. Relaunch (paneId "%1" -> "%2") & rewind to a turn that already existed BEFORE Lectern started (no restoredDraft!) -> SILENT!
  const tOld = new CompletionSoundTracker();
  tOld.observe([snapInput("w1\ns1", "agy", base)], { enabled: true, ready: true, now: 1000 });
  tOld.observe([snapInput("w1\ns1", "agy", { ...base, paneId: "%2", status: "working" })], { enabled: true, ready: true, now: 2000 });
  assert.deepEqual(tOld.observe([snapInput("w1\ns1", "agy", { ...base, paneId: "%2", status: "idle" })], { enabled: true, ready: true, now: 3000 }), [], "relaunch (paneId switch) must not chime");
  tOld.observe([snapInput("w1\ns1", "agy", { ...base, paneId: "%2", status: "working" })], { enabled: true, ready: true, now: 10_000 });
  assert.deepEqual(tOld.observe([snapInput("w1\ns1", "agy", { ...base, paneId: "%2", status: "idle", messages: base.messages.slice(0, 2), transcriptPosition: { inode: "i1", offset: 2000 } })], { enabled: true, ready: true, now: 11_000 }), [], "rewind to pre-launch turn must not chime even without restoredDraft");

  // 3. Background task exit attaching bare taskNotifications (no new model text/tools) must NEVER chime on background -> idle!
  const tBg = new CompletionSoundTracker();
  tBg.observe([snapInput("w1\nsb", "claude", { ...base, sessionId: "sb", background: "1 个后台任务" })], { enabled: true, ready: true, now: 1000 });
  const withNotice = base.messages.map((m, i) => i === base.messages.length - 1 ? { ...m, taskNotifications: [{ id: "n1", text: "shell exited" }] } : m);
  assert.deepEqual(tBg.observe([snapInput("w1\nsb", "claude", { ...base, sessionId: "sb", background: undefined, messages: withNotice })], { enabled: true, ready: true, now: 5000 }), [], "bare taskNotifications without new model reply must not chime");
});

test('foreground deltas preserve background readers, full scans forget removed sessions', () => {
  const tracker = new CompletionSoundTracker();
  const options = { enabled: true, ready: true };
  const first = item('one', 'claude', working(), { paneId: '%1', hasSnapshot: true });
  const second = item('two', 'codex', working(), { paneId: '%2', hasSnapshot: true });
  const answer = { ...second, state: idle(), replyKey: 'answer-1', transcriptPosition: { inode: 'i', offset: 240 } };
  assert.deepEqual(tracker.observe([first, second], options), []);
  for (let i = 0; i < 250; i++) {
    const update = { ...first, transcriptPosition: { inode: 'j', offset: i } };
    assert.deepEqual(tracker.observe([update], { ...options, scanned: new Set() }), []);
  }
  assert.deepEqual(tracker.observe([first, answer], options), [
    { key: 'two', cli: 'codex', position: { inode: 'i', offset: 240 } },
  ]);
  assert.deepEqual(tracker.observe([answer], { ...options, scanned: new Set() }), []);
  assert.deepEqual(tracker.observe([second], options), []);
  assert.deepEqual(tracker.observe([], options), []);
  assert.deepEqual(tracker.observe([{ ...answer, replyKey: 'answer-2' }], options), [], 'reopening seeds existing replies');
});

test('completion scans ignore loading-only and receipt changes but include both sides of moves and observer loss', () => {
  const byId = new Map(['one', 'two', 'three'].map(id => [id, { id, name: id, cwd: '/tmp', kind: 'local' as const }]));
  const data = { workspace: byId.get('two')!, sessions: [], panes: [] };
  const initial = { byId, discoveries: { two: { data, loading: false } }, observations: new Map(), resumes: new Map(),
    workspaceId: 'one', sessionId: 'chat' };
  assert.equal(completionFolders(undefined, initial), undefined);
  assert.equal(completionFolders(initial, { ...initial, byId: new Map() }), undefined);
  assert.equal(completionFolders(initial, { ...initial, resumes: new Map() }), undefined);
  const pending = { ...initial, discoveries: { two: { data, loading: true, unreadSessionIds: new Set(['chat']) } } };
  assert.equal(completionFolders(pending, pending)?.size, 0);
  assert.equal(completionFolders(initial, pending)?.size, 0);
  const failed = { ...initial, discoveries: { two: { data, loading: false, error: 'offline' } } };
  assert.deepEqual([...completionFolders(pending, failed)!], ['two']);
  assert.deepEqual([...completionFolders(failed, initial)!], ['two']);
  const observation = { status: 'working' as const, paneId: '%9' };
  const changed = { ...initial, discoveries: { two: { data: { ...data }, loading: false } },
    observations: new Map([['three\nchat', observation]]) };
  assert.deepEqual([...completionFolders(initial, changed)!].sort(), ['three', 'two']);
  assert.deepEqual([...completionFolders(changed, initial)!].sort(), ['three', 'two']);
  assert.deepEqual([...completionFolders(changed, { ...changed, workspaceId: 'two' })!].sort(), ['one', 'two']);
  assert.deepEqual([...completionFolders(changed, { ...changed, sessionId: 'other' })!], ['one']);
  assert.deepEqual([...completionFolders(changed, { ...changed, observations: new Map([['three\nchat', { ...observation }]]) })!], ['three']);
});

test('a scan may retire a missing chat only in its own project and must preserve other in-flight replies', () => {
  const tracker = new CompletionSoundTracker(), options = { enabled: true, ready: true };
  const first = item('one\nsame', 'claude', working(), { paneId: '%1', hasSnapshot: true });
  const second = item('two\nsame', 'codex', working(), { paneId: '%2', hasSnapshot: true });
  tracker.observe([first, second], options);
  const scan = (folder: string) => ({ ...options, scanned: new Set([folder]) });
  assert.deepEqual(tracker.observe([], scan('one')), []);
  const done = (input: CompletionTrackInput) => ({ ...input, state: idle(), replyKey: 'answer' });
  assert.deepEqual(tracker.observe([done(first)], scan('one')), [], 'reopened chat seeds silently');
  assert.deepEqual(tracker.observe([done(second)], scan('two')).map(e => e.key), ['two\nsame']);
  assert.deepEqual(tracker.observe([done(first), done(second)], options), [], 'later full scan never replays the chime');
});
