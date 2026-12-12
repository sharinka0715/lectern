// The sidebar's tabs, one per CLI (shared/cli-kinds.ts SHOWN_CLIS: Claude Code, Antigravity and Codex): each has its own
// machines (saved SSH connections), folders and conversation discovery. A folder's tab is its Workspace.agent; a
// machine's, its profile's.
import { createContext, useContext } from "react";
import type { Workspace } from "../shared/types";
import { agentWords } from "../shared/i18n";
import { CLI_INFO, cliOf } from "../shared/cli-kinds";
import type { AgentKind, ConnectionProfile } from "./desktop-state";

export const workspaceAgent = (workspace: Pick<Workspace, "agent">): AgentKind => cliOf(workspace);
export const profileAgent = (profile: Pick<ConnectionProfile, "agent">): AgentKind => cliOf(profile);
export const agentWorkspaces = <T extends Pick<Workspace, "agent">>(workspaces: T[], agent: AgentKind) => workspaces.filter(workspace => workspaceAgent(workspace) === agent);
export const agentConnections = (connections: ConnectionProfile[], agent: AgentKind) => connections.filter(profile => profileAgent(profile) === agent);
/** What a new folder or machine of the tab carries. */
export { agentField } from "../shared/cli-kinds";
/** The tab's name as shown (never "agy" or "codex"). */
export const agentLabel = (agent: AgentKind) => CLI_INFO[agent].label;
/** What a conversation's chat shows differently per CLI (docs/adding-a-cli.md). */
export interface CliDisplay {
  /** Replies may hold HTML, shown as such (markdown-html.ts replyHtml). */
  replyHtml: boolean;
  /** The steps before a reply's answer fold into one process (ChatMessage.processes). */
  processFolds: boolean;
  /** The step list belongs to the turn that made it (turn-tasks.ts); otherwise the task list stays at the bottom. */
  turnTasks: boolean;
  /** Takes Lectern's custom settings file (ConversationSettingsDialog); without it the draft, the resume and the
   * sidebar's menu offer none (Codex CLI: its own config.toml). */
  settingsFile: boolean;
  /** The time a turn took as the CLI records it counts the waits for the user's approvals and answers (Codex CLI's
   * task_complete duration_ms runs from the turn's start: core/src/turn_timing.rs), not as Claude Code's does. */
  timeWithWaits: boolean;
}
export const CLI_DISPLAY: Record<AgentKind, CliDisplay> = {
  claude: { replyHtml: false, processFolds: false, turnTasks: false, settingsFile: true, timeWithWaits: false },
  agy: { replyHtml: true, processFolds: true, turnTasks: true, settingsFile: true, timeWithWaits: false },
  // Its records mark commentary and tools as the process and the final answer as the answer (codex/transcript.ts agyStep);
  // no HTML in replies (Codex's instructions ask for Markdown styled by its terminal, which shows HTML as written; none
  // of the replies sampled had any, docs/codex.md); update_plan's list (when the user turned it on) is each call's
  // whole list, the turn's. Codex takes no settings file (codex.settingsFileUnsupported).
  codex: { replyHtml: false, processFolds: true, turnTasks: true, settingsFile: false, timeWithWaits: true },
};
/** The CLI of the conversation a chat pane shows (its folder's, else the sidebar tab's): components in it name that
 * CLI in their messages (`t(key, useAgentWords())`, shared/i18n.ts `{cli}` and `{assistant}`). */
export const AgentContext = createContext<AgentKind>("claude");
export const useAgent = () => useContext(AgentContext);
export const useAgentWords = () => agentWords(useContext(AgentContext));
