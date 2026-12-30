import type { ChatMessage, GoalObservation, SessionSnapshot } from './types';

/** True while a /goal loop is autonomously continuing and does NOT yet need user intervention
 * (not met, not failed, not cleared, and not paused). */
export function isGoalContinuing(goal: Pick<GoalObservation, 'status' | 'phase' | 'screen' | 'history'> | undefined): boolean {
  if (!goal || goal.history || goal.status !== 'active') return false;
  if (goal.phase === 'paused' || goal.screen?.state === 'paused') return false;
  return true;
}

/** True when a /goal explicitly ended or paused in a state that needs the user's attention (met, failed, or paused). */
export function isGoalNeedsAttention(goal: Pick<GoalObservation, 'status' | 'phase' | 'screen' | 'history'> | undefined): boolean {
  if (!goal || goal.history || isGoalContinuing(goal)) return false;
  return goal.status === 'met' || goal.status === 'failed' || goal.phase === 'paused' || goal.screen?.state === 'paused';
}

function hashText(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

// Each poll observes the latest 32 replies, often unchanged across thousands of polls.
const hashes = new WeakMap<object, { text: string; hash: string }>();
function replyHash(message: Pick<ChatMessage, 'text'>) {
  const old = hashes.get(message);
  if (old && old.text === message.text) return old.hash;
  const hash = hashText(message.text);
  hashes.set(message, { text: message.text, hash });
  return hash;
}

/** Stable identity of a persisted, completed, non-interrupted assistant reply.
 * Excludes taskNotifications so bare background-task exit notices never masquerade as a new reply. */
export function assistantReplyKey(message: Pick<ChatMessage, 'id' | 'role' | 'source' | 'status' | 'interrupted' | 'text' | 'tools' | 'timing'> | undefined): string | undefined {
  if (!message || message.role !== 'assistant' || message.source !== 'jsonl' || message.status === 'streaming' || message.interrupted === true) {
    return undefined;
  }
  return `${message.id}:${message.text.length}:${replyHash(message)}:${message.tools.length}:${message.timing?.at ?? ''}`;
}

const MAX_KNOWN_REPLY_KEYS = 32;

export interface SnapshotCompletionMeta {
  interrupted: boolean;
  goalActive: boolean;
  goalNeedsAttention: boolean;
  nonReplyIdle: boolean;
  replyKey?: string;
  /** Completed assistant reply keys already present on the snapshot (newest up to 32), for rewind/history seeding. */
  knownReplyKeys: string[];
  completedReplyOffset?: number;
}

/** Extracts completion-chime & unread-alignment metadata from a live SessionSnapshot so main-process
 * SidebarStatusObservation and renderer-side visible snapshots stay 100% consistent. */
export function snapshotCompletionMeta(snapshot: Pick<SessionSnapshot,
  'status' | 'background' | 'messages' | 'transcriptPosition' | 'goal' | 'turnControls' | 'lastCompact' | 'settingBusy' | 'trustBusy' | 'terminalControl'>): SnapshotCompletionMeta {
  const lastMessage = snapshot.messages.at(-1);
  const interrupted = lastMessage?.role === 'assistant' && lastMessage.interrupted === true;
  const goalActive = isGoalContinuing(snapshot.goal);
  const goalNeedsAttention = isGoalNeedsAttention(snapshot.goal);
  const nonReplyIdle = !!(
    snapshot.turnControls?.restoredDraft
    || snapshot.turnControls?.rewind
    || snapshot.turnControls?.compacting
    || snapshot.lastCompact
    || snapshot.settingBusy
    || snapshot.trustBusy
    || snapshot.terminalControl
  );
  const replyKey = assistantReplyKey(lastMessage);
  const knownReplyKeys: string[] = [];
  for (let i = Math.max(0, snapshot.messages.length - MAX_KNOWN_REPLY_KEYS * 2); i < snapshot.messages.length; i++) {
    const key = assistantReplyKey(snapshot.messages[i]);
    if (key) knownReplyKeys.push(key);
  }
  if (knownReplyKeys.length > MAX_KNOWN_REPLY_KEYS) knownReplyKeys.splice(0, knownReplyKeys.length - MAX_KNOWN_REPLY_KEYS);
  const completedReplyOffset = snapshot.status === 'idle' && !snapshot.background && !goalActive && !nonReplyIdle
    && !!replyKey && snapshot.transcriptPosition
    ? snapshot.transcriptPosition.offset : undefined;
  return { interrupted, goalActive, goalNeedsAttention, nonReplyIdle, replyKey, knownReplyKeys, completedReplyOffset };
}
