import type { GoalObservation, SessionSnapshot } from './types';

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

export interface SnapshotCompletionMeta {
  interrupted: boolean;
  goalActive: boolean;
  goalNeedsAttention: boolean;
  nonReplyIdle: boolean;
  replyKey?: string;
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
  // Idle states that result from control/bookkeeping actions rather than a fresh assistant reply:
  // rewind / stop restoring the prompt back to the box, open rewind picker, compaction (in progress or just finished),
  // model/effort switching, folder trust, or active terminal takeover.
  const nonReplyIdle = !!(
    snapshot.turnControls?.restoredDraft
    || snapshot.turnControls?.rewind
    || snapshot.turnControls?.compacting
    || snapshot.lastCompact
    || snapshot.settingBusy
    || snapshot.trustBusy
    || snapshot.terminalControl
  );
  const cleanFinishedAssistant = lastMessage?.role === 'assistant' && lastMessage.status !== 'streaming' && !interrupted;
  const replyKey = cleanFinishedAssistant
    ? `${lastMessage.id}:${lastMessage.text.length}:${lastMessage.tools.length}:${lastMessage.taskNotifications?.length ?? 0}:${lastMessage.timing?.at ?? ''}`
    : undefined;
  const completedReplyOffset = snapshot.status === 'idle' && !snapshot.background && !goalActive && !nonReplyIdle
    && cleanFinishedAssistant && snapshot.transcriptPosition
    ? snapshot.transcriptPosition.offset : undefined;
  return { interrupted, goalActive, goalNeedsAttention, nonReplyIdle, replyKey, completedReplyOffset };
}
