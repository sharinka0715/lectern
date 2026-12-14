/**
 * VS Code's preview tab (workbench.editor.enablePreview), for every strip of tabs in Lectern: the conversation tabs of
 * each pane and each group of the side panel. A single click opens a "preview" tab (its title in italics), at most one
 * per strip, which the next preview replaces; opening to keep (a double click, Enter, the command center, a drop …),
 * working in it, or moving it makes a tab stay. Checked against VS Code's editorGroupModel.ts (UI v3 spec, appendix E).
 */

/** A strip as the rule sees it: how many tabs, the shown one and the preview one (-1: none). */
export interface StripShape { count: number; shown: number; preview: number }
/**
 * What opening a tab that is not in the strip does: the preview tab to remove first (if any), where the new tab goes
 * once that one is gone, and whether the new tab is the preview tab.
 */
export interface OpenPlan { remove?: number; index: number; preview: boolean }

/**
 * Opening a tab not in the strip: it goes right of the shown tab (at the end when none is shown). To keep, nothing else
 * changes. As a preview, it replaces the strip's preview tab: that one goes, and when it stood before the new place the
 * place moves left with it, so a preview replacing the shown preview takes its very place. Opening a tab already in
 * the strip does not come here: it is just shown (and kept when asked to keep).
 */
export function planOpen(strip: StripShape, keep: boolean): OpenPlan {
  const target = strip.shown >= 0 && strip.shown < strip.count ? strip.shown + 1 : strip.count;
  if (keep || strip.preview < 0 || strip.preview >= strip.count) return { index: target, preview: !keep };
  return { remove: strip.preview, index: target > strip.preview ? target - 1 : target, preview: true };
}

/** Applies a plan to a list: the new item placed, the removed preview gone. */
export function applyOpen<T>(list: readonly T[], plan: OpenPlan, item: T): T[] {
  const next = plan.remove === undefined ? [...list] : list.filter((_, i) => i !== plan.remove);
  next.splice(Math.max(0, Math.min(plan.index, next.length)), 0, item);
  return next;
}
