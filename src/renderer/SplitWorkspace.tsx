import type { ReactNode } from "react";
import type { ChatView } from "../shared/types";
/** Sent by a tab strip that took a dragged conversation. */
export const chatDroppedEvent = "lectern-chat-dropped";

/** Single-pane conversation container (in-window split retired in favor of Chrome-style independent windows). */
export function SplitWorkspace({
  view,
  children,
}: {
  view: ChatView;
  children: ReactNode;
  second?: ReactNode;
}) {
  if (view === "secondary") return <>{children}</>;
  return (
    <div className="split-workspace" data-direction="columns">
      <div className="desk-pane" data-view="primary" data-active="true">
        {children}
      </div>
    </div>
  );
}
