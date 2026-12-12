import type { AgentKind } from "./desktop-state";

/** Each CLI's own mark (assets/*.svg say where they are from): the activity bar's views, the status bar's CLI, the
 * command center's rows and the tabs when the window has tabs of both. None: the place shows no mark. */
export const agentMarks: Record<AgentKind, string | undefined> = {
  claude: new URL("./assets/claude-code.svg", import.meta.url).href,
  agy: new URL("./assets/antigravity.svg", import.meta.url).href,
  // TODO(codex): Codex CLI's published mark, fetched and credited like the others, before it is a shown CLI.
  codex: undefined,
};
