// A pane keeps the transcript of each of its tabs as it was last shown: switching back to a tab shows the same
// elements again at once (no empty frame, no second render of every message, the older pages it had read still
// there), and the conversation's reader in the main process (kept for open tabs, SessionViews.setOpenChats) brings
// what came meanwhile as a small update. A transcript not shown is rendered into a detached element (no layout, no
// style work, out of every document query) inside <Activity mode="hidden"> (its effects and observers are let go
// until it shows again: ConversationTranscript keeps the reader's place on the way out and restores it on the way
// back, reading-position.ts). Keep recent views that fit both budgets. An evicted view mounts afresh.
import { Activity, useLayoutEffect, useRef, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { AgentContext } from "./agents";
import type { AgentKind } from "./desktop-state";

export const MAX_PARKED = 20;
// A code block with highlighted tokens can create more DOM than hundreds
// of plain replies. Charge actual element counts, once a view leaves the
// foreground. The main reader still owns all loaded pages after eviction.
export const MAX_PARKED_ELEMENTS = 60_000;
export function parkedKeys(recent: ReadonlyArray<readonly [string, { elements: { length: number } }]>) {
  let remaining = MAX_PARKED_ELEMENTS;
  const keys: string[] = [];
  for (const [key, item] of recent) {
    const size = item.elements.length;
    if (size > remaining) continue;
    keys.push(key);
    remaining -= size;
    if (keys.length === MAX_PARKED) break;
  }
  return keys;
}

export interface TranscriptSlot {
  /** The element the transcript renders into: in the pane while shown, detached otherwise. */
  host: HTMLDivElement;
  /** The conversation (desktop-state archiveKey); none for a new chat or a folder, which are never kept. */
  chat?: string;
  agent: AgentKind;
  /** The transcript as last shown with its own snapshot: what shows while it is kept, and again at first. */
  element?: ReactElement;
  shownAt: number;
  /** A live collection, updated by the browser on subtree changes. Reading its
   * length needs no layout and an unchanged detached tree can reuse the count. */
  elements: HTMLCollection;
}
export type TranscriptSlots = Map<string, TranscriptSlot>;

let clock = 0;

/** The slot of `key`, made when it has none (a new element, not in any document yet). */
export function slotOf(slots: TranscriptSlots, key: string, chat: string | undefined, agent: AgentKind) {
  let slot = slots.get(key);
  if (!slot) {
    const host = document.createElement("div");
    host.className = "transcript-slot";
    slots.set(key, slot = { host, chat, agent, shownAt: 0, elements: host.getElementsByTagName('*') });
  }
  return slot;
}

/** Where the shown transcript goes: its slot's element is moved in before the transcript's own layout effects run. */
function TranscriptHost({ host }: { host: HTMLDivElement }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { box.current?.replaceChildren(host); }, [host]);
  return <div ref={box} className="transcript-host" />;
}

/**
 * The pane's transcripts: `live` shown (`keep`: it has its conversation's own snapshot, so it is what shows when the
 * tab comes back), and the kept ones of its other tabs (`kept`: the conversation still has a tab here and this slot
 * is still its transcript) hidden.
 */
export function TranscriptSlotsView({ slots, live, keep, kept }: {
  slots: TranscriptSlots;
  live: { key: string; chat?: string; agent: AgentKind; element: ReactElement };
  keep: boolean;
  kept: (chat: string, key: string) => boolean;
}) {
  const shownSlot = slotOf(slots, live.key, live.chat, live.agent);
  const parked = parkedKeys([...slots].filter(([key, slot]) => key !== live.key && slot.element && slot.chat && kept(slot.chat, key))
    .sort(([, a], [, b]) => b.shownAt - a.shownAt));
  const rendered = new Set([live.key, ...parked]);
  useLayoutEffect(() => {
    shownSlot.shownAt = ++clock;
    if (keep && live.chat) shownSlot.element = live.element;
    // The others are gone from the tree now (closed, moved away, reloaded, or the oldest past MAX_PARKED).
    for (const key of [...slots.keys()]) if (!rendered.has(key)) slots.delete(key);
  });
  return <>
    <TranscriptHost host={shownSlot.host} />
    {[...slots].filter(([key]) => rendered.has(key)).map(([key, slot]) => createPortal(
      <AgentContext.Provider value={slot.agent}>
        <Activity mode={key === live.key ? "visible" : "hidden"}>{key === live.key ? live.element : slot.element}</Activity>
      </AgentContext.Provider>, slot.host, key))}
  </>;
}
