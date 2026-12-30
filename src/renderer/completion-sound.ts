import type { CliKind } from "../shared/cli-kinds";
import type { SidebarSessionState } from "./sidebar-status";
import type { SidebarStatusObservation, Workspace } from "../shared/types";
import type { WorkspaceDiscoveryState } from "./workspace-discovery-cache";

interface CompletionScope {
  byId: ReadonlyMap<string, Workspace>;
  discoveries: Record<string, WorkspaceDiscoveryState>;
  observations: ReadonlyMap<string, SidebarStatusObservation>;
  resumes: ReadonlyMap<string, unknown>;
  workspaceId?: string;
  sessionId?: string;
}

// Keys are archiveKey(workspaceId, sessionId), shared by tabs and observations.
const folderOf = (key: string) => key.slice(0, key.indexOf("\n"));
const foregroundOnly: ReadonlySet<string> = new Set();

/** Undefined means a fresh inventory. Otherwise reconcile only folders
 * whose evidence changed, plus the foreground snapshot on every update. */
export function completionFolders(before: CompletionScope | undefined, after: CompletionScope): ReadonlySet<string> | undefined {
  if (!before || before.byId !== after.byId || before.resumes !== after.resumes) return;
  if (before === after) return foregroundOnly;
  const folders = new Set<string>();
  if (before.workspaceId !== after.workspaceId || before.sessionId !== after.sessionId) {
    if (before.workspaceId) folders.add(before.workspaceId);
    if (after.workspaceId) folders.add(after.workspaceId);
  }
  if (before.discoveries !== after.discoveries) {
    for (const id of after.byId.keys()) {
      const a = before.discoveries[id], b = after.discoveries[id];
      if (a?.data !== b?.data || a?.error !== b?.error) folders.add(id);
    }
  }
  if (before.observations !== after.observations) {
    for (const [key, value] of after.observations)
      if (before.observations.get(key) !== value) folders.add(folderOf(key));
    for (const key of before.observations.keys())
      if (!after.observations.has(key)) folders.add(folderOf(key));
  }
  return folders;
}

export type SoundPhase = "working" | "goal" | "sleeping" | "waiting" | "background" | "idle" | "history" | "error" | "unknown";

export interface CompletionTrackInput {
  key: string;
  cli: CliKind;
  state: Pick<SidebarSessionState, "kind" | "dot" | "live" | "sleeping" | "background" | "loading">;
  /** Live tmux pane id currently attached to this conversation, if any (change indicates resume/relaunch/rebind). */
  paneId?: string;
  /** Discovery reply progress (proven end of the newest finished reply). */
  progress?: { inode: string; offset: number; completedThrough?: number; reset?: boolean };
  /** Active snapshot transcript position (used to avoid double-chiming when discovery catches up). */
  transcriptPosition?: { inode: string; offset: number };
  /** Live reader proven finished reply offset (from SessionViews observation or live snapshot). */
  completedReplyOffset?: number;
  /** True when the latest assistant message on an active snapshot was interrupted by the user. */
  interrupted?: boolean;
  /** True while an autonomous /goal loop is continuing (not met, failed, paused, or cleared). */
  goalActive?: boolean;
  /** True when a /goal ended or paused in a state requiring user intervention (met, failed, or paused). */
  goalNeedsAttention?: boolean;
  /** True when idle resulted from a non-reply action (rewind/stop restored draft, compact, model switch, trust, takeover). */
  nonReplyIdle?: boolean;
  /** True when backed by a live reader snapshot or SidebarStatusObservation (enables replyKey verification). */
  hasSnapshot?: boolean;
  /** Stable identity of the newest completed non-interrupted assistant reply on the snapshot. */
  replyKey?: string;
  /** All completed assistant reply keys already present on the snapshot (seeds history/rewind deduplication). */
  knownReplyKeys?: readonly string[];
  /** True when the session was just selected/switched/resumed/forked or received a reader's initial snapshot (sync silently). */
  suppressTransition?: boolean;
}

export interface CompletionSoundEvent {
  key: string;
  cli: CliKind;
  /** Transcript position of the newly finished reply, when known (used to align unread blue dots in the same tick). */
  position?: { inode: string; offset: number };
}

interface SessionRecord {
  phase: SoundPhase;
  paneId?: string;
  paneBooting: boolean;
  hasEverSeenSnapshot: boolean;
  inode?: string;
  seenCompleted: number;
  seenReplyKeys: Set<string>;
  lastChimedAt?: number;
}

const DISCOVERY_CATCHUP_MS = 15_000;
const AUTO_PLAY_COOLDOWN_MS = 250;
const MAX_SEEN_REPLY_KEYS = 64;

function rememberReplyKey(keys: Set<string>, replyKey: string | undefined) {
  if (!replyKey) return;
  keys.delete(replyKey);
  keys.add(replyKey);
  while (keys.size > MAX_SEEN_REPLY_KEYS) keys.delete(keys.values().next().value!);
}

function rememberReplyKeys(keys: Set<string>, list: readonly string[] | undefined, single?: string) {
  if (list) for (const k of list) rememberReplyKey(keys, k);
  rememberReplyKey(keys, single);
}

export function soundPhaseOf(state: CompletionTrackInput["state"], goalActive = false): SoundPhase {
  if (state.loading) return "unknown";
  if (state.dot === "error" || state.kind === "error") return "error";
  if (state.dot === "waiting" || state.kind === "waiting") return "waiting";
  if (state.sleeping) return "sleeping";
  if (goalActive && (state.kind === "working" || (state.kind === "idle" && state.live === true))) return "goal";
  if (state.kind === "working") return "working";
  if (state.kind === "idle" && state.live === true) return state.background ? "background" : "idle";
  if (state.kind === "history") return "history";
  return "unknown";
}

/**
 * Tracks live conversations across all workspaces and emits a completion event only when a reply
 * completely finishes (live idle, not interrupted, and no background tasks still running).
 */
export class CompletionSoundTracker {
  private readonly sessions = new Map<string, SessionRecord>();

  reset() {
    this.sessions.clear();
  }

  observe(
    inputs: readonly CompletionTrackInput[],
    options: { enabled: boolean; ready: boolean; now?: number; scanned?: ReadonlySet<string> },
  ): CompletionSoundEvent[] {
    const now = options.now ?? Date.now();
    const canEmit = options.enabled && options.ready;
    const events: CompletionSoundEvent[] = [];
    // A missing chat can be forgotten only within a reconciled folder.
    // An empty set covers a foreground update, with no evidence of removals.
    const { scanned } = options;
    const present = options.ready && scanned?.size !== 0 ? new Set<string>() : undefined;

    for (const input of inputs) {
      present?.add(input.key);
      const phase = soundPhaseOf(input.state, input.goalActive);
      const prev = this.sessions.get(input.key);
      const inode = input.progress?.inode ?? input.transcriptPosition?.inode;
      const completed = Math.max(input.progress?.completedThrough ?? -1, input.completedReplyOffset ?? -1);
      const completedOffset = completed >= 0 ? completed : undefined;
      const eofOffset = Math.max(input.progress?.offset ?? 0, input.transcriptPosition?.offset ?? 0);
      const snapOffset = input.transcriptPosition?.offset;

      if (!prev) {
        // Seed with all bytes and reply keys already present on disk/snapshot so existing replies never false-fire later.
        // Leave replyKey unseeded while in an active /goal loop so its final met/paused answer can chime when it ends.
        const initialCompleted = Math.max(completedOffset ?? 0, eofOffset);
        const seenReplyKeys = new Set<string>();
        if (phase !== "goal") rememberReplyKeys(seenReplyKeys, input.knownReplyKeys, input.replyKey);
        this.sessions.set(input.key, {
          phase, paneId: input.paneId, paneBooting: false, hasEverSeenSnapshot: !!input.hasSnapshot,
          inode, seenCompleted: initialCompleted, seenReplyKeys,
        });
        continue;
      }

      const paneAttachedOrSwitched = !!input.paneId && input.paneId !== prev.paneId;
      const hadPriorSession = prev.phase === "history" || prev.paneId !== undefined
        || prev.seenCompleted > 0 || prev.seenReplyKeys.size > 0
        || input.replyKey !== undefined || (input.knownReplyKeys?.length ?? 0) > 0;
      const paneBooting = prev.paneBooting || (paneAttachedOrSwitched && hadPriorSession);

      // Preserve the prior known phase across transient connecting/loading states while still capturing
      // pane attach/relaunch boot state so resuming a saved chat never chimes once it settles.
      if (phase === "unknown") {
        if (paneAttachedOrSwitched) {
          prev.paneId = input.paneId;
          if (hadPriorSession) prev.paneBooting = true;
        }
        continue;
      }

      const firstSnapshot = !!input.hasSnapshot && !prev.hasEverSeenSnapshot;
      const sameInode = !prev.inode || prev.inode === "missing" || !inode || prev.inode === inode;
      const offsetGrew = sameInode && eofOffset > prev.seenCompleted;
      if (firstSnapshot && phase !== "goal") {
        const allowFreshIdle = phase === "idle" && offsetGrew && !paneBooting && !input.suppressTransition && !input.nonReplyIdle && !input.interrupted;
        if (input.knownReplyKeys) {
          for (const k of input.knownReplyKeys) if (!allowFreshIdle || k !== input.replyKey) rememberReplyKey(prev.seenReplyKeys, k);
        }
        if (!allowFreshIdle) rememberReplyKey(prev.seenReplyKeys, input.replyKey);
      }
      // File truncation/rewind (progress.reset === true) is never a completed reply.
      const progressAdvanced = completedOffset !== undefined
        && input.progress?.reset !== true
        && sameInode && completedOffset > prev.seenCompleted;
      const inCatchupWindow = prev.lastChimedAt !== undefined && now - prev.lastChimedAt >= 0 && now - prev.lastChimedAt < DISCOVERY_CATCHUP_MS;
      const hasNewSnapshotReply = input.replyKey !== undefined && !prev.seenReplyKeys.has(input.replyKey);

      let fired = false;
      if (canEmit && phase === "idle" && !input.interrupted && !input.nonReplyIdle && !input.suppressTransition && !paneBooting) {
        if (input.hasSnapshot) {
          if (hasNewSnapshotReply) {
            if (prev.phase === "working") {
              fired = true;
            } else if (prev.phase === "goal" && input.goalNeedsAttention === true) {
              fired = true;
            } else if (!inCatchupWindow && (prev.phase === "background" || (progressAdvanced && (prev.phase === "idle" || prev.phase === "waiting")))) {
              fired = true;
            }
          }
        } else if (progressAdvanced) {
          if (prev.phase === "working") {
            fired = true;
          } else if (prev.phase === "goal" && input.goalNeedsAttention === true) {
            fired = true;
          } else if (!inCatchupWindow && (prev.phase === "idle" || prev.phase === "waiting" || prev.phase === "background")) {
            fired = true;
          }
        }
      }

      if (fired) {
        const eventOffset = completedOffset ?? snapOffset ?? input.progress?.offset;
        const position = inode && eventOffset !== undefined ? { inode, offset: eventOffset } : undefined;
        events.push({ key: input.key, cli: input.cli, ...(position && { position }) });
      }

      const nextInode = inode ?? prev.inode;
      const baseCompleted = nextInode && prev.inode && prev.inode !== "missing" && nextInode !== prev.inode ? 0 : prev.seenCompleted;
      // On entering background, record the turn's EOF so cancelling/clearing background work without a new reply
      // never false-chimes; while staying in background or active /goal, keep seen state frozen so a fast wakeup
      // reply or final goal reply still chimes once it lands cleanly.
      const stayingBackground = phase === "background" && prev.phase === "background";
      const enteringBackground = phase === "background" && prev.phase !== "background";
      const seedSeen = phase !== "goal" && !stayingBackground && (
        phase === "idle" || enteringBackground || phase === "history" || phase === "waiting"
        || phase === "sleeping" || phase === "error" || paneBooting
        || input.suppressTransition === true || input.nonReplyIdle === true || input.interrupted === true
      );
      const nextCompleted = Math.max(
        baseCompleted,
        stayingBackground || phase === "goal" ? 0 : (completedOffset ?? 0),
        seedSeen ? eofOffset : 0,
      );
      if (seedSeen) rememberReplyKeys(prev.seenReplyKeys, input.knownReplyKeys, input.replyKey);
      const nextPaneId = phase === "history" ? undefined : (input.paneId ?? prev.paneId);
      const nextPaneBooting = nextPaneId ? (paneBooting && phase === "working") : false;
      const nextChimedAt = fired ? now : (phase === "working" || phase === "goal") ? undefined : prev.lastChimedAt;
      this.sessions.set(input.key, {
        phase, paneId: nextPaneId, paneBooting: nextPaneBooting,
        hasEverSeenSnapshot: prev.hasEverSeenSnapshot || !!input.hasSnapshot,
        inode: nextInode, seenCompleted: nextCompleted, seenReplyKeys: prev.seenReplyKeys, lastChimedAt: nextChimedAt,
      });
    }

    if (present) {
      for (const key of this.sessions.keys()) {
        if (!present.has(key) && (!scanned || scanned.has(folderOf(key)))) this.sessions.delete(key);
      }
    }

    return events;
  }
}

/** Distinct completion chimes for each CLI (Claude C5, Antigravity A4, Codex X3). */
export const COMPLETION_SOUND_URLS: Record<CliKind, string> = {
  claude: new URL("./assets/sounds/claude-complete.wav", import.meta.url).href,
  agy: new URL("./assets/sounds/agy-complete.wav", import.meta.url).href,
  codex: new URL("./assets/sounds/codex-complete.wav", import.meta.url).href,
};

const lastAutoPlayedAt: Partial<Record<CliKind, number>> = {};
let activePreview: HTMLAudioElement | undefined;

function startAudio(cli: CliKind, onCreate?: (audio: HTMLAudioElement) => void) {
  if (typeof Audio === "undefined") return;
  try {
    const audio = new Audio(COMPLETION_SOUND_URLS[cli]);
    audio.volume = 0.85;
    onCreate?.(audio);
    void audio.play().catch(() => { /* Headless or audio-restricted environment: fail silently. */ });
  } catch { /* Ignore audio playback errors. */ }
}

/** Play the automatic completion chime for `cli`, with short per-CLI burst deduplication. */
export function playCompletionSound(cli: CliKind, now = Date.now()) {
  const prev = lastAutoPlayedAt[cli];
  if (prev !== undefined && now - prev >= 0 && now - prev < AUTO_PLAY_COOLDOWN_MS) return false;
  lastAutoPlayedAt[cli] = now;
  startAudio(cli);
  return true;
}

/** Immediately audition `cli`'s completion chime in Settings, interrupting any prior preview. */
export function previewCompletionSound(cli: CliKind) {
  if (activePreview) {
    try { activePreview.pause(); activePreview.currentTime = 0; } catch { /* ignore */ }
    activePreview = undefined;
  }
  startAudio(cli, audio => {
    activePreview = audio;
    audio.addEventListener("ended", () => { if (activePreview === audio) activePreview = undefined; }, { once: true });
  });
}
