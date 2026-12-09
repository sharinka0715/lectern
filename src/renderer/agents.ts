// The sidebar's two tabs, Claude Code and Antigravity: each has its own machines (saved SSH connections),
// folders and conversation discovery. A folder's tab is its Workspace.agent; a machine's, its profile's.
import { createContext, useContext } from "react";
import type { Workspace } from "../shared/types";
import { agentWords } from "../shared/i18n";
import type { AgentKind, ConnectionProfile } from "./desktop-state";

export const workspaceAgent = (workspace: Pick<Workspace, "agent">): AgentKind => workspace.agent === "agy" ? "agy" : "claude";
export const profileAgent = (profile: Pick<ConnectionProfile, "agent">): AgentKind => profile.agent === "agy" ? "agy" : "claude";
export const agentWorkspaces = <T extends Pick<Workspace, "agent">>(workspaces: T[], agent: AgentKind) => workspaces.filter(workspace => workspaceAgent(workspace) === agent);
export const agentConnections = (connections: ConnectionProfile[], agent: AgentKind) => connections.filter(profile => profileAgent(profile) === agent);
/** What a new folder or machine of the tab carries. */
export const agentField = (agent: AgentKind) => agent === "agy" ? { agent: "agy" as const } : {};
/** The tab's name as shown (never "agy"). */
export const agentLabel = (agent: AgentKind) => agent === "agy" ? "Antigravity" : "Claude Code";
/** The CLI of the conversation a chat pane shows (its folder's, else the sidebar tab's): components in it name that
 * CLI in their messages (`t(key, useAgentWords())`, shared/i18n.ts `{cli}` and `{assistant}`). */
export const AgentContext = createContext<AgentKind>("claude");
export const useAgent = () => useContext(AgentContext);
export const useAgentWords = () => agentWords(useContext(AgentContext));
