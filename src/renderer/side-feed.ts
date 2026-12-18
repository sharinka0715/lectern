import { useEffect, useSyncExternalStore } from 'react';
import type { ActivityKind, SessionActivity } from '../shared/activity';
import type { ChatView, Workspace } from '../shared/types';
import type { SideOwner } from './desktop-state';

/**
 * What the right panel knows of each conversation it has tabs of (UI v3, T03). The panel belongs to the window, the
 * conversations' data to the screens showing them: each screen feeds its conversation here while it shows it. A
 * conversation no screen shows keeps what it was fed last (`view` unset): its activity tabs say since when.
 */
export interface ChatFeed {
  owner: SideOwner;
  workspace: Workspace;
  /** The conversation's name (its tab's), for the path row and tabs that name their conversation. */
  title: string;
  items: SessionActivity[];
  /** The activity has every subagent of the session (Claude Code 2.1.310+): their files need no listing. */
  listed: boolean;
  /** The screen showing it; unset when none does (its readers in the main process are gone). */
  view?: ChatView;
  /** When it was fed last (ms). */
  at: number;
}
interface Feed { chats: ReadonlyMap<string, ChatFeed>; workspaces: readonly Workspace[]; platform: string; demo: boolean; vscode: boolean }

const key = (owner: SideOwner) => `${owner.workspaceId}:${owner.sessionId}`;
let feed: Feed = { chats: new Map(), workspaces: [], platform: '', demo: false, vscode: false };
const listeners = new Set<() => void>();
function set(next: Feed) { feed = next; for (const listener of listeners) listener(); }
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function useSideFeed(): Feed { return useSyncExternalStore(subscribe, () => feed); }
export const chatFeed = (owner: SideOwner | undefined) => owner ? feed.chats.get(key(owner)) : undefined;
export const feedOf = (state: Feed, owner: SideOwner | undefined) => owner ? state.chats.get(key(owner)) : undefined;

/** The folders and window environment the side panel knows (a file tab reads through its folder). */
export function feedWorkspaces(workspaces: readonly Workspace[], platform = feed.platform, demo = feed.demo, vscode = feed.vscode) {
  if (workspaces !== feed.workspaces || platform !== feed.platform || demo !== feed.demo || vscode !== feed.vscode)
    set({ ...feed, workspaces, platform, demo, vscode });
}
/**
 * A screen's conversation, fed while the screen shows it (a hook of the screen). When the screen shows another one
 * or goes, the old one stays known, no longer shown.
 */
export function useFeedChat(view: ChatView, chat: Omit<ChatFeed, 'view' | 'at'> | undefined) {
  useEffect(() => {
    if (!chat) return;
    const id = key(chat.owner);
    set({ ...feed, chats: new Map(feed.chats).set(id, { ...chat, view, at: Date.now() }) });
  }, [chat, view]);
  const id = chat && key(chat.owner);
  useEffect(() => {
    if (!id) return;
    return () => {
      const known = feed.chats.get(id);
      if (known?.view === view) set({ ...feed, chats: new Map(feed.chats).set(id, { ...known, view: undefined }) });
    };
  }, [id, view]);
}
/** Forgets conversations no tab names any more. */
export function forgetChats(keep: (owner: SideOwner) => boolean) {
  const chats = [...feed.chats].filter(([, chat]) => chat.view || keep(chat.owner));
  if (chats.length !== feed.chats.size) set({ ...feed, chats: new Map(chats) });
}

/** The activity card's 在侧栏打开 for a kind: the conversation's 活动 tab scrolls to it (a token per ask). */
let reveals: ReadonlyMap<string, { kind: ActivityKind; token: number }> = new Map();
let revealToken = 0;
const revealListeners = new Set<() => void>();
export function revealTasks(owner: SideOwner, kind: ActivityKind) {
  reveals = new Map(reveals).set(key(owner), { kind, token: ++revealToken });
  for (const listener of revealListeners) listener();
}
export function useReveal(owner: SideOwner | undefined) {
  const all = useSyncExternalStore(listener => { revealListeners.add(listener); return () => { revealListeners.delete(listener); }; }, () => reveals);
  return owner ? all.get(key(owner)) : undefined;
}

/**
 * The tab opened last and when: a list's row hides behind the tab it opens (one group), so the second click of a double
 * click lands on that tab's content; a double click there right after keeps it (SideGroup).
 */
let lastOpened: { key: string; at: number } | undefined;
export const noteOpened = (key: string) => { lastOpened = { key, at: performance.now() }; };
export const openedJustNow = (within = 600) => lastOpened && performance.now() - lastOpened.at < within ? lastOpened.key : undefined;
