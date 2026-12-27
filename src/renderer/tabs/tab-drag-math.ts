/**
 * Pure geometry helpers for Chrome-style tab strip dragging and reserved insertion slots.
 * Keeps hover slot calculation mathematically oscillation-free even while a placeholder expands.
 */
export interface TabBox {
  left: number;
  width: number;
}

/**
 * Compute insertion index from `clientX`, compensating for an already-rendered placeholder at `currentSlot`
 * so hovering inside the expanded placeholder never oscillates between adjacent indices.
 */
export function computeHoverSlotIndex(
  clientX: number,
  tabs: readonly TabBox[],
  currentSlot?: number,
  placeholderSpan = 0,
): number {
  for (let i = 0; i < tabs.length; i++) {
    const shift = currentSlot !== undefined && i >= currentSlot ? placeholderSpan : 0;
    const unshiftedMid = tabs[i].left - shift + tabs[i].width / 2;
    if (clientX < unshiftedMid) return i;
  }
  return tabs.length;
}

/** Vertical distance (px) outside a strip's top/bottom bounds (0 while inside the strip). */
export function verticalTearOffDistance(clientY: number, stripTop: number, stripBottom: number): number {
  if (clientY < stripTop) return stripTop - clientY;
  if (clientY > stripBottom) return clientY - stripBottom;
  return 0;
}

/** Clamp the inline dragged tab's horizontal translate so it stays neatly inside the tab strip runway. */
export function clampInlineTranslate(
  clientX: number,
  grabOffsetX: number,
  naturalLeft: number,
  tabWidth: number,
  stripLeft: number,
  stripRight: number,
): number {
  const raw = clientX - grabOffsetX - naturalLeft;
  const minTx = stripLeft - naturalLeft;
  const maxTx = Math.max(minTx, stripRight - tabWidth - naturalLeft);
  return Math.max(minTx, Math.min(maxTx, raw));
}
