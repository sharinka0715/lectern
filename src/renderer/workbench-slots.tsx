import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Places in the window's chrome that show the focused pane's items: the status bar (StatusBar.tsx). The primary
 * pane owns the chrome and provides them. */
export interface WorkbenchSlots {
  status?: HTMLElement | null;
}
export const WorkbenchSlotsContext = createContext<WorkbenchSlots>({});

/** Its children go to that place of the window while `shown` (the pane has the focus), else nowhere. */
export function InSlot({ slot, shown, children }: { slot: keyof WorkbenchSlots; shown: boolean; children: ReactNode }) {
  const target = useContext(WorkbenchSlotsContext)[slot];
  return shown && target ? createPortal(children, target) : null;
}
