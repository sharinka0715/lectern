// The time zone of one conversation's times: the 7d refill and prompt cache times on its status row, its replies' end
// times and its turn rail's card. The setting (Settings › Appearance) picks this computer's zone, a UTC offset, or
// each machine's own: a conversation on an SSH machine then uses the zone that machine's host check read
// (backend/host-probe.ts), one on this computer this computer's. Each split pane, and each conversation shown in the
// side panel, goes by its own conversation's machine.
import { useMemo, useSyncExternalStore, type ReactNode } from "react";
import type { WorkspaceEndpoint } from "../shared/types";
import { desktopState, subscribeDesktop } from "./desktop-state";
import { useHostTools } from "./host-tools";
import { conversationZone, MACHINE_ZONE, type ShownZone } from "./quota-time";
import { TurnClockProvider } from "./TurnTiming";
import { machineName } from "./workspace-machines";

const preference = () => desktopState().quotaTimeZone;

/** The zone of the conversation in `workspace` (absent: this computer's). The same object while it does not change. */
export function useConversationZone(workspace?: WorkspaceEndpoint): ShownZone {
  const chosen = useSyncExternalStore(subscribeDesktop, preference, preference);
  const ssh = workspace?.kind === "ssh" && chosen === MACHINE_ZONE ? workspace : undefined;
  const nameOf = () => ssh ? machineName(ssh, "", desktopState().connections) : "";
  const name = useSyncExternalStore(subscribeDesktop, nameOf, nameOf);
  // Kept per machine for the window (host-tools.ts); a recheck keeps the previous reply's tools meanwhile.
  const status = useHostTools()(ssh ?? { kind: "local" });
  const read = status && "tools" in status ? status.tools?.timeZone : undefined;
  const zone = conversationZone(chosen, ssh && { name, zone: read });
  const key = JSON.stringify(zone);
  return useMemo(() => zone, [key]);
}

/** The clock of one conversation's replies and turn rail (TurnTiming.tsx), in its zone. */
export function ConversationClock({ workspace, children }: { workspace?: WorkspaceEndpoint; children: ReactNode }) {
  return <TurnClockProvider zone={useConversationZone(workspace)}>{children}</TurnClockProvider>;
}
