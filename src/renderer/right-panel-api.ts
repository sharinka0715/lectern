import { createContext, useContext } from "react";
import type { ActivityKind, SessionActivity } from "../shared/activity";
import type { MessageAttachment } from "../shared/types";
import type { LineRange } from "./artifact-paths";
import type { SideOwner } from "./desktop-state";

/** What can open in the side panel (UI v3 T01, T03). */
export type SideTarget =
  | { kind: "file"; path: string; lines?: LineRange }
  | { kind: "attachment"; file: MessageAttachment }
  /** A subagent, background shell, monitor or schedule; or, with only `group`, the first of that kind. */
  | { kind: "task"; item?: SessionActivity; group?: ActivityKind }
  /** The conversation's file list (its working folder, or `folder`). */
  | { kind: "files"; folder?: string }
  /** The conversation's activity list. */
  | { kind: "activity" };
export interface OpenOptions {
  /** To stay (a double click, Enter): not as the group's preview tab. */
  keep?: boolean;
  /** Ctrl/⌘ + click: in the other group (a new one below when there is one group). */
  beside?: boolean;
}
export interface RightPanelApi {
  /** The pane's conversation, whose tabs the panel opens (none: no conversation shown). */
  readonly owner?: SideOwner;
  open(target: SideTarget, options?: OpenOptions): void;
  /** A pane's 「活动」「文件」 buttons: open the conversation's list tab, show it, or close it when it is shown. */
  toggleList(kind: "activity" | "files"): void;
  /** Whether that list tab is shown (the button's pressed state). */
  listShown(kind: "activity" | "files"): boolean;
  /** Hides the panel, or shows it again (Ctrl+Alt+B). */
  toggle(): void;
  close(): void;
  readonly shown: boolean;
}

const nowhere: RightPanelApi = { open() {}, toggleList() {}, listShown: () => false, toggle() {}, close() {}, shown: false };
/** Each pane provides its own: what is opened from its conversation (the transcript, the activity card, a permission
 * card, the input box) goes through it. */
export const RightPanelContext = createContext<RightPanelApi>(nowhere);
export const useRightPanel = () => useContext(RightPanelContext);
