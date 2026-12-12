// The coding-agent CLIs Lectern drives in tmux: Claude Code, Antigravity CLI (src/agy) and Codex CLI (src/codex,
// still to come). Stored records (workspaces.json's folders, the renderer's saved machines, discovery targets, the
// quit dialog's rows) keep the field they always had, `agent`, absent for Claude Code, so files written before
// another CLI existed read the same. Code that does something per CLI looks it up here or switches over CliKind:
// adding a CLI is then a type error wherever it has to be decided (docs/adding-a-cli.md).

export const CLI_KINDS = ['claude', 'agy', 'codex'] as const;
export type CliKind = typeof CLI_KINDS[number];
/** A stored `agent` field's values: every CLI but Claude Code, which is the field's absence. */
export type CliAgent = Exclude<CliKind, 'claude'>;
export const CLI_AGENTS: readonly CliAgent[] = ['agy', 'codex'];
export const isCliKind = (value: unknown): value is CliKind => (CLI_KINDS as readonly unknown[]).includes(value);
export const isCliAgent = (value: unknown): value is CliAgent => (CLI_AGENTS as readonly unknown[]).includes(value);
/** The CLI of a folder, machine, discovery target or quit row. */
export const cliOf = (item: { agent?: CliAgent } | undefined): CliKind => item?.agent ?? 'claude';
/** What a record of that CLI stores: nothing for Claude Code. */
export const agentField = (kind: CliKind): { agent?: CliAgent } => kind === 'claude' ? {} : { agent: kind };

export interface CliInfo {
  /** The program as shown, `{cli}` in messages (shared/i18n.ts agentWords). */
  cli: string;
  /** Who replies, as shown: `{assistant}`. */
  assistant: string;
  /** The activity bar's and the sidebar's name for its view. */
  label: string;
  /** The tmux sessions Lectern starts for it. Claude Code's are the other `lectern-` ones (`lectern-` + session id). */
  sessionPrefix?: string;
}
/** Names as shown: never the code's short names (agy, codex). */
export const CLI_INFO: Record<CliKind, CliInfo> = {
  claude: { cli: 'Claude Code', assistant: 'Claude', label: 'Claude Code' },
  agy: { cli: 'Antigravity CLI', assistant: 'Antigravity', label: 'Antigravity', sessionPrefix: 'lectern-agy-' },
  codex: { cli: 'Codex CLI', assistant: 'Codex', label: 'Codex', sessionPrefix: 'lectern-codex-' },
};

/** The CLIs the activity bar, the sidebar and the command center offer, in order. Codex CLI joins once it has a
 * backend (src/backend/index.ts cliBackends); until then a codex folder is refused there. */
export const SHOWN_CLIS = ['claude', 'agy'] as const satisfies readonly CliKind[];
export type ShownCli = typeof SHOWN_CLIS[number];
export const isShownCli = (value: unknown): value is ShownCli => (SHOWN_CLIS as readonly unknown[]).includes(value);
