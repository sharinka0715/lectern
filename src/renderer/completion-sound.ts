import type { CliKind } from "../shared/cli-kinds";
import type { SidebarSessionState } from "./sidebar-status";

export type SoundPhase = "working" | "sleeping" | "waiting" | "background" | "idle" | "history" | "error" | "unknown";

export interface CompletionTrackInput {
  key: string;
  cli: CliKind;
  state: Pick<SidebarSessionState, "kind" | "dot" | "live" | "sleeping" | "background" | "loading">;
  /** Discovery reply progress (proven end of the newest finished reply). */
  progress?: { inode: string; offset: number; completedThrough?: number; reset?: boolean };
  /** Active snapshot transcript position (used to avoid double-chiming when discovery catches up). */
  transcriptPosition?: { inode: string; offset: number };
  /** True when the latest assistant message on an active snapshot was interrupted by the user. */
  interrupted?: boolean;
}

export interface CompletionSoundEvent {
  key: string;
  cli: CliKind;
}

interface SessionRecord {
  phase: SoundPhase;
  inode?: string;
  seenCompleted: number;
  lastChimedAt?: number;
}

const DISCOVERY_CATCHUP_MS = 15_000;
const AUTO_PLAY_COOLDOWN_MS = 250;

export function soundPhaseOf(state: CompletionTrackInput["state"]): SoundPhase {
  if (state.loading) return "unknown";
  if (state.dot === "error" || state.kind === "error") return "error";
  if (state.dot === "waiting" || state.kind === "waiting") return "waiting";
  if (state.sleeping) return "sleeping";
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
    options: { enabled: boolean; ready: boolean; now?: number },
  ): CompletionSoundEvent[] {
    const now = options.now ?? Date.now();
    const canEmit = options.enabled && options.ready;
    const events: CompletionSoundEvent[] = [];
    const present = new Set<string>();

    for (const input of inputs) {
      present.add(input.key);
      const phase = soundPhaseOf(input.state);
      const prev = this.sessions.get(input.key);
      const inode = input.progress?.inode ?? input.transcriptPosition?.inode;
      const completed = input.progress?.completedThrough;
      const snapOffset = input.transcriptPosition?.offset;

      if (!prev) {
        const initialCompleted = Math.max(completed ?? 0, phase === "idle" ? (snapOffset ?? 0) : 0);
        this.sessions.set(input.key, { phase, inode, seenCompleted: initialCompleted });
        continue;
      }

      // Preserve the prior known phase across transient connecting/loading states so resuming a saved
      // chat stays "history" (no chime) while switching into a working chat keeps "working".
      if (phase === "unknown") continue;

      const sameInode = !prev.inode || !inode || prev.inode === inode;
      const progressAdvanced = completed !== undefined
        && ((sameInode && completed > prev.seenCompleted) || (!sameInode && input.progress?.reset === true));
      const inCatchupWindow = prev.lastChimedAt !== undefined && now - prev.lastChimedAt >= 0 && now - prev.lastChimedAt < DISCOVERY_CATCHUP_MS;

      let fired = false;
      if (canEmit && phase === "idle" && !input.interrupted) {
        if (prev.phase === "working") {
          fired = true;
        } else if (progressAdvanced && !inCatchupWindow && (prev.phase === "idle" || prev.phase === "waiting" || prev.phase === "background")) {
          fired = true;
        }
      }

      if (fired) events.push({ key: input.key, cli: input.cli });

      const nextInode = inode ?? prev.inode;
      const baseCompleted = nextInode && prev.inode && nextInode !== prev.inode ? 0 : prev.seenCompleted;
      const nextCompleted = Math.max(
        baseCompleted,
        completed ?? 0,
        fired && snapOffset !== undefined ? snapOffset : 0,
      );
      const nextChimedAt = fired ? now : phase === "working" ? undefined : prev.lastChimedAt;
      this.sessions.set(input.key, { phase, inode: nextInode, seenCompleted: nextCompleted, lastChimedAt: nextChimedAt });
    }

    if (options.ready) {
      for (const key of [...this.sessions.keys()]) {
        if (!present.has(key)) this.sessions.delete(key);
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
