import { useLayoutEffect, useRef, type RefObject } from "react";
import { prefersReducedMotion } from "./content-fade";
import "./entrance.css";

/** Past the entrance's spring (--spring-snappy-dur, 370 ms): the mark goes even when no animationend comes. */
const ENTRANCE_MS = 400;

/**
 * A floating panel's entrance (entrance.css), played once when it opens: the element is marked with
 * `data-enter` until its own animation ends. Not keyed to a selector, which would play it again each time the
 * element goes back into the document: a tab's conversation shown again (<Activity> runs the effects again, the
 * refs stay), or a menu kept while its pane re-renders. `mountOpen`: whether being mounted open counts as opening
 * (a menu or bar rendered only while open) or not (a card that is open when its conversation first shows).
 */
export function useEntrance(element: RefObject<HTMLElement | null>, open = true, mountOpen = true) {
  const wasOpen = useRef(!mountOpen && open);
  useLayoutEffect(() => {
    const opened = open && !wasOpen.current, node = element.current;
    wasOpen.current = open;
    if (!opened || !node || prefersReducedMotion()) return;
    node.setAttribute("data-enter", "");
    const done = () => node.removeAttribute("data-enter");
    const ended = (event: AnimationEvent) => { if (event.target === node) done(); };
    const timer = window.setTimeout(done, ENTRANCE_MS);
    node.addEventListener("animationend", ended);
    return () => { window.clearTimeout(timer); node.removeEventListener("animationend", ended); done(); };
  }, [open, element]);
}
