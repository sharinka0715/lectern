// Where the reader left each conversation that has a tab, while another one shows in its pane: switching back (a
// tab, Ctrl+Tab, the sidebar, closing the tab shown, transferring to another window) brings it back there. Kept in
// memory for this run; a closed tab forgets it. ConversationTranscript keeps it when it goes and asks for it when
// the conversation's messages come in again.
import type { ChatMessage } from "../shared/types";
import { archiveKey, chatTabIn, desktopState, subscribeDesktop, type ChatTarget } from "./desktop-state";

/**
 * Reading older messages: `message` was the first one in view, its top `offset` px from the top of the view (negative
 * when it began above). `turn` is the record of the prompt that opens its turn and `after` how many messages after
 * that prompt it is: message ids number the turns in the order a reader found them, so a fresh read (the reader left
 * the cache, its folder was saved) gives them other ids, and the turn finds it again, once its page is read again.
 * A conversation left at its latest message has none: it comes back at its latest message, new replies included.
 */
export interface ReadingPosition {
  message: string;
  turn?: string;
  after: number;
  offset: number;
}

type Chat = Pick<ChatTarget, "workspaceId" | "sessionId">;

/** The first prompt record at or before `at`: the start of its turn, or -1 when none of the loaded ones opens it. */
function turnStart(messages: readonly ChatMessage[], at: number) {
  let start = at;
  while (start >= 0 && !messages[start].recordUuid) start--;
  return start;
}

/** The position of message `id`, `offset` px below the top of the view. */
export function readingAnchor(messages: readonly ChatMessage[], id: string, offset: number): ReadingPosition | undefined {
  const at = messages.findIndex(message => message.id === id);
  if (at < 0) return undefined;
  const start = turnStart(messages, at);
  return start < 0 ? { message: id, after: at, offset } : { message: id, turn: messages[start].recordUuid, after: at - start, offset };
}

/**
 * The index of the position's message among `messages`: the same id in the same turn, else the message as far after
 * the turn's prompt (at most its last one). -1 while its turn is not loaded.
 */
export function anchorIndex(messages: readonly ChatMessage[], position: ReadingPosition): number {
  const at = messages.findIndex(message => message.id === position.message);
  if (at >= 0) {
    const start = turnStart(messages, at);
    // Without a turn (it came before any loaded prompt) the id is all there is.
    if (!position.turn || start >= 0 && messages[start].recordUuid === position.turn) return at;
  }
  if (!position.turn) return -1;
  const start = messages.findIndex(message => message.recordUuid === position.turn);
  if (start < 0) return -1;
  let end = start + 1;
  while (end < messages.length && !messages[end].recordUuid) end++;
  return Math.min(start + position.after, end - 1);
}

const positions = new Map<string, ReadingPosition>();
const liveProviders = new Set<(chat: Chat) => ReadingPosition | undefined>();
const hasTab = (chat: Chat) => !!chatTabIn({ ...chat, title: "" });

/** Register a live visible pane's reading position getter so tab detach/transfer inherits scroll offset immediately. */
export function registerLiveReadingProvider(provider: (chat: Chat) => ReadingPosition | undefined) {
  liveProviders.add(provider);
  return () => { liveProviders.delete(provider); };
}

/** Non-destructively read the live or parked reading position for `chat` (used during cross-window tab transfer). */
export function peekReading(chat: Chat): ReadingPosition | undefined {
  if (!chat.workspaceId || !chat.sessionId) return undefined;
  for (const provider of liveProviders) {
    const live = provider(chat);
    if (live) return live;
  }
  return positions.get(archiveKey(chat.workspaceId, chat.sessionId));
}

/** Seed a reading position for a tab arriving from another window (even before its tab is committed into state). */
export function seedTransferredReading(chat: Chat, position: ReadingPosition | undefined) {
  if (!position || !chat.workspaceId || !chat.sessionId) return;
  positions.set(archiveKey(chat.workspaceId, chat.sessionId), position);
}

/** The reader leaves `chat` reading older messages there; none: at its latest message (nothing to bring back). */
export function keepReading(chat: Chat, position: ReadingPosition | undefined) {
  const key = archiveKey(chat.workspaceId, chat.sessionId);
  // A closed tab (or one replaced in place: a new session id, a started draft) forgets where it was.
  if (position && chat.sessionId && hasTab(chat)) positions.set(key, position);
  else positions.delete(key);
}
/** Where the reader left `chat`, now that it shows again (taken: the transcript showing it keeps it from now on). */
export function takeReading(chat: Chat): ReadingPosition | undefined {
  const key = archiveKey(chat.workspaceId, chat.sessionId), kept = positions.get(key);
  positions.delete(key);
  return kept;
}
/** Closing a tab (or its pane) forgets where it was read. */
let { tabs: knownTabs, split: knownSplit } = desktopState();
subscribeDesktop(() => {
  const { tabs, split } = desktopState();
  if (knownTabs === tabs && knownSplit === split) return;
  knownTabs = tabs;
  knownSplit = split;
  if (!positions.size) return;
  const live = new Set<string>();
  for (const tab of tabs.primary) live.add(archiveKey(tab.workspaceId, tab.sessionId));
  if (split) for (const tab of tabs.secondary) live.add(archiveKey(tab.workspaceId, tab.sessionId));
  for (const key of positions.keys()) if (!live.has(key)) positions.delete(key);
});
