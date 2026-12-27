import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  COMPLETION_SOUND_URLS,
  CompletionSoundTracker,
  soundPhaseOf,
  type CompletionTrackInput,
} from "../src/renderer/completion-sound";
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
    item("w1\ns1", "claude", idle()),
    item("w2\ns2", "agy", working()),
    item("w3\ns3", "codex", working()),
  ], { enabled: true, ready: true, now: 1000 }), []);

  // Claude starts working, Agy finishes with NO background tasks, Codex finishes WITH background tasks still running.
  assert.deepEqual(tracker.observe([
    item("w1\ns1", "claude", working()),
    item("w2\ns2", "agy", idle()),
    item("w3\ns3", "codex", background()),
  ], { enabled: true, ready: true, now: 2000 }), [{ key: "w2\ns2", cli: "agy" }]);

  // Claude finishes cleanly; Codex background clears without a new reply (no chime yet!).
  assert.deepEqual(tracker.observe([
    item("w1\ns1", "claude", idle()),
    item("w2\ns2", "agy", idle()),
    item("w3\ns3", "codex", idle()),
  ], { enabled: true, ready: true, now: 3000 }), [{ key: "w1\ns1", cli: "claude" }]);

  // Codex wakes up to write final reply, then finishes with no background tasks -> chimes codex.
  assert.deepEqual(tracker.observe([
    item("w1\ns1", "claude", idle()),
    item("w2\ns2", "agy", idle()),
    item("w3\ns3", "codex", working()),
  ], { enabled: true, ready: true, now: 4000 }), []);
  assert.deepEqual(tracker.observe([
    item("w1\ns1", "claude", idle()),
    item("w2\ns2", "agy", idle()),
    item("w3\ns3", "codex", idle()),
  ], { enabled: true, ready: true, now: 5000 }), [{ key: "w3\ns3", cli: "codex" }]);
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
    item("w1\ns1", "claude", idle(), { transcriptPosition: { inode: "i1", offset: 2500 } }),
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
