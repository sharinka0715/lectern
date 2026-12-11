import { useLayoutEffect, type RefObject } from "react";
import { prefersReducedMotion } from "./content-fade";
import "./panel-entrance.css";

/** Past the entrance (--dur-3, 260 ms): the mark goes without waiting for an animationend, which reduced motion or a
 * hidden window never sends. */
const ENTRANCE_MS = 400;

/**
 * A side panel opening: `data-panel-enter` on it for the length of its content's entrance (panel-entrance.css). Not a
 * selector of its own, which would play again each time a child is put back or the panel is mounted again. Returns
 * the clean-up.
 */
export function markPanelEntrance(node: HTMLElement): () => void {
  if (prefersReducedMotion()) return () => {};
  node.setAttribute("data-panel-enter", "");
  const timer = window.setTimeout(() => node.removeAttribute("data-panel-enter"), ENTRANCE_MS);
  return () => { window.clearTimeout(timer); node.removeAttribute("data-panel-enter"); };
}

/** Panels of each kind mounted in each container (a pane's layout, the handoff dialog's body). */
const mounted = new WeakMap<Element, Map<string, number>>();

/**
 * The entrance of a panel React mounts when it opens (the task column, the file preview): played when there was no
 * panel of this kind in its container, not when it is mounted again under a new key in the same commit (another
 * conversation in the pane, the next file in the preview), whose unmount is only counted after the commit.
 */
export function usePanelEntrance(element: RefObject<HTMLElement | null>, kind: string) {
  useLayoutEffect(() => {
    const node = element.current, container = node?.parentElement;
    if (!node || !container) return;
    const counts = mounted.get(container) ?? new Map<string, number>();
    mounted.set(container, counts);
    const opening = !counts.get(kind);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    const stop = opening ? markPanelEntrance(node) : undefined;
    return () => {
      stop?.();
      queueMicrotask(() => counts.set(kind, (counts.get(kind) ?? 1) - 1));
    };
  }, [element, kind]);
}
