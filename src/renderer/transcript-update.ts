import { sameValue } from './stable-messages';

/** Structural props that decide whether ConversationTranscript needs to re-render and run measureDock/dockFade. */
export interface TranscriptUpdateProps {
  workspace?: unknown;
  sessionId?: string;
  chat?: { workspaceId: string; sessionId: string };
  resume?: boolean;
  replyDetail: unknown;
  showThinkingAsText: boolean;
  working?: boolean;
  sleeping?: boolean;
  sleepDurationMs?: number;
  messages?: readonly unknown[];
  tasks?: readonly unknown[];
  turnTasks?: unknown;
  historyPage?: { hasOlder?: boolean; cursor?: string };
  dock?: unknown;
  dockQuiet?: string;
  dockKey?: string;
  loadEarlier?: unknown;
  turnIndex?: unknown;
  loadThroughTurn?: unknown;
  onFollowLatest?: unknown;
  openArtifact?: unknown;
  onRewind?: unknown;
  onQuote?: unknown;
  overlay?: unknown;
  children?: unknown;
}

/** True when a prop that actually affects the transcript, dock fade, or welcome fallback changed. Pure composer typing
 * in ChatPane leaves all of these identical, skipping render and getSnapshotBeforeUpdate's measureDock reflow. */
export function shouldTranscriptUpdate(prev: TranscriptUpdateProps, next: TranscriptUpdateProps): boolean {
  if (prev.workspace !== next.workspace || prev.sessionId !== next.sessionId
    || prev.chat?.workspaceId !== next.chat?.workspaceId || prev.chat?.sessionId !== next.chat?.sessionId
    || prev.resume !== next.resume || prev.replyDetail !== next.replyDetail
    || prev.showThinkingAsText !== next.showThinkingAsText || prev.working !== next.working || prev.sleeping !== next.sleeping
    || prev.sleepDurationMs !== next.sleepDurationMs || prev.messages !== next.messages
    || !sameValue(prev.tasks, next.tasks) || !sameValue(prev.turnTasks, next.turnTasks)
    || prev.historyPage?.hasOlder !== next.historyPage?.hasOlder || prev.historyPage?.cursor !== next.historyPage?.cursor
    || prev.dock !== next.dock
    || prev.dockQuiet !== next.dockQuiet || prev.dockKey !== next.dockKey
    || prev.loadEarlier !== next.loadEarlier || prev.turnIndex !== next.turnIndex
    || prev.loadThroughTurn !== next.loadThroughTurn || prev.onFollowLatest !== next.onFollowLatest
    || prev.openArtifact !== next.openArtifact
    || prev.onRewind !== next.onRewind || prev.onQuote !== next.onQuote
    || prev.overlay !== next.overlay) return true;
  const hasContent = !!(next.messages?.length || next.tasks?.length || next.historyPage?.hasOlder);
  return !hasContent && prev.children !== next.children;
}
