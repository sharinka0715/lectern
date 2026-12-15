import { useEffect, useState } from "react";
import { AlertTriangle, Check, Copy, Loader2, RefreshCw, SquareTerminal, X } from "lucide-react";
import { installHints, machineParams, OLDEST_TESTED_CLAUDE, CLAUDE_UPDATE, outdatedClaude, agyVersionNotice, AGY_UPDATE, TESTED_AGY, codexVersionNotice, CODEX_UPDATE, TESTED_CODEX, problemText, systemLabel, toolList, toolName, type HostAgent, type HostTool, type HostTools } from "../shared/host-tools";
import { hostMissing, type HostToolsStatus } from "./host-tools";
import { agentWords, t, type MessageKey } from "../shared/i18n";
import "./host-tools.css";

/** One command with a copy button (the system clipboard through the main process). */
function CommandLine({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), 1500); return () => clearTimeout(timer); }, [copied]);
  return <div className="host-tools-command">
    <code>{command}</code>
    <button type="button" className="icon-button" aria-label={t('hostTools.copyCommand')} title={t(copied ? 'hostTools.copied' : 'hostTools.copyCommand')}
      onClick={() => void window.desktop.copyText(command).then(() => setCopied(true))}>{copied ? <Check size={14}/> : <Copy size={14}/>}</button>
  </div>;
}

/**
 * A machine without tmux or Claude Code: what is missing, the install commands for its
 * system and Recheck. It has no close button; it goes away once a recheck finds both.
 * `machine`: the SSH machine's name, undefined for this computer.
 */
export function HostToolsNotice({ machineKey, machine, status, agents, onRecheck, onLocate }: { machineKey: string; machine?: string; status: HostToolsStatus; agents?: readonly HostAgent[]; onRecheck(): void;
  /** Opens Settings → CLI locations (absent in the demo). */
  onLocate?(): void }) {
  const missing = hostMissing(status, agents), tools = "tools" in status ? status.tools : undefined;
  if (!missing.length || !tools) return null;
  const checking = status.state === "checking";
  return <section className="host-tools-notice" role="alert" aria-label={t('hostTools.title', { ...machineParams(machine), tools: toolList(missing) })}
    data-machine-key={machineKey} data-missing={missing.join(" ")}>
    <div className="host-tools-heading">
      <AlertTriangle size={18}/>
      <strong>{t('hostTools.title', { ...machineParams(machine), tools: toolList(missing) })}</strong>
      <span className="host-tools-system">{t('hostTools.system', { system: systemLabel(tools) })}</span>
    </div>
    {/* Named after the folders' CLI when they share one; Claude Code's words when they are mixed. */}
    <p>{t('hostTools.explain', agentWords(agents?.length && agents.every(agent => agent === agents[0]) ? agents[0] : undefined))}</p>
    {missing.map(tool => <ToolSteps key={tool} tool={tool} tools={tools}/>)}
    {onLocate && missing.some(tool => tool !== 'tmux') && <p className="host-tools-note">{t('cliPaths.noticeHint')}</p>}
    <div className="host-tools-actions">
      {onLocate && missing.some(tool => tool !== 'tmux') && <button type="button" onClick={onLocate}><SquareTerminal size={14}/>{t('cliPaths.openSettings')}</button>}
      <button type="button" onClick={onRecheck} disabled={checking}>
        {checking ? <Loader2 size={14} className="rotating"/> : <RefreshCw size={14}/>}{t(checking ? 'hostTools.checking' : 'hostTools.recheck')}
      </button>
    </div>
  </section>;
}

/** What to do after installing a CLI: sign in once in a terminal. */
const SIGN_IN_AFTER: Record<HostTool, MessageKey | undefined> = { tmux: undefined, claude: 'hostTools.signInAfter', agy: 'agy.signInAfter', codex: 'codex.signInAfter' };

function ToolSteps({ tool, tools }: { tool: HostTool; tools: HostTools }) {
  const hints = installHints(tools, tool), state = tools[tool];
  return <div className="host-tools-tool" data-tool={tool}>
    <h4>{t('hostTools.installTool', { tool: toolName(tool) })}</h4>
    {/* Found or set, but not usable: why, before how to install it. */}
    {state?.problem && <p className="host-tools-problem" data-problem={state.problem.reason}>
      {t('cliPaths.noticeProblem', { path: state.configured ?? state.path ?? '', problem: problemText(state.problem) })}</p>}
    {hints.length ? hints.map(hint => <div key={hint.command} className="host-tools-step">
      <span>{t(hint.label, hint.params)}</span>
      <CommandLine command={hint.command}/>
    </div>) : <span>{t('hostTools.noHint')}</span>}
    {SIGN_IN_AFTER[tool] && <p className="host-tools-note">{t(SIGN_IN_AFTER[tool]!)}</p>}
  </div>;
}

/** A check that could not run (not a missing tool): said quietly, with Recheck. */
export function HostCheckFailed({ machine, message, onRecheck, agent }: { machine?: string; message: string; onRecheck(): void; agent?: string }) {
  return <div className="notice-banner host-check-failed" role="status">
    <span>{t('hostTools.checkFailed', { ...agentWords(agent), ...machineParams(machine), message })}</span>
    <button type="button" onClick={onRecheck}>{t('hostTools.recheck')}</button>
  </div>;
}

// Dismissed warnings stay dismissed for the window's life (per machine and version).
const dismissed = new Set<string>();
/** Claude Code older than the oldest tested version: a gentle warning, never a block. */
export function OutdatedClaude({ machineKey, machine, tools }: { machineKey: string; machine?: string; tools: HostTools }) {
  const version = outdatedClaude(tools), id = `${machineKey}\n${version}`;
  const [, setRevision] = useState(0);
  if (!version || dismissed.has(id)) return null;
  return <div className="notice-banner host-tools-outdated" role="status" data-machine-key={machineKey}>
    <span>{t('hostTools.outdated', { ...machineParams(machine), version, oldest: OLDEST_TESTED_CLAUDE })}</span>
    <CommandLine command={CLAUDE_UPDATE}/>
    <button type="button" className="icon-button" aria-label={t('hostTools.dismiss')} title={t('hostTools.dismiss')}
      onClick={() => { dismissed.add(id); setRevision(n => n + 1); }}><X size={14}/></button>
  </div>;
}

/** Antigravity CLI other than the release Lectern is tested with: older, its update command; newer, a check for a newer
 * Lectern. Gentle, dismissible, never a block (like OutdatedClaude). */
export function AgyVersion({ machineKey, machine, tools, onCheckUpdates }: { machineKey: string; machine?: string; tools: HostTools; onCheckUpdates?(): void }) {
  const notice = agyVersionNotice(tools), id = `${machineKey}\nagy ${notice?.version}`;
  const [, setRevision] = useState(0);
  if (!notice || dismissed.has(id)) return null;
  const params = { ...machineParams(machine), version: notice.version, tested: TESTED_AGY };
  return <div className="notice-banner host-tools-outdated" role="status" data-machine-key={machineKey} data-agy-version={notice.newer ? 'newer' : 'older'}>
    <span>{t(notice.newer ? 'hostTools.agyNewer' : 'hostTools.agyOlder', params)}</span>
    {notice.newer ? onCheckUpdates && <button type="button" onClick={onCheckUpdates}>{t('hostTools.checkLecternUpdate')}</button>
      : <CommandLine command={AGY_UPDATE}/>}
    <button type="button" className="icon-button" aria-label={t('hostTools.dismiss')} title={t('hostTools.dismiss')}
      onClick={() => { dismissed.add(id); setRevision(n => n + 1); }}><X size={14}/></button>
  </div>;
}

/** Codex CLI other than the release Lectern is tested with (like AgyVersion): older, its update; newer, a check for a
 * newer Lectern. Dismissible, never a block. */
export function CodexVersion({ machineKey, machine, tools, onCheckUpdates }: { machineKey: string; machine?: string; tools: HostTools; onCheckUpdates?(): void }) {
  const notice = codexVersionNotice(tools), id = `${machineKey}\ncodex ${notice?.version}`;
  const [, setRevision] = useState(0);
  if (!notice || dismissed.has(id)) return null;
  const params = { ...machineParams(machine), version: notice.version, tested: TESTED_CODEX };
  return <div className="notice-banner host-tools-outdated" role="status" data-machine-key={machineKey} data-codex-version={notice.newer ? 'newer' : 'older'}>
    <span>{t(notice.newer ? 'codex.newer' : 'codex.older', params)}</span>
    {notice.newer ? onCheckUpdates && <button type="button" onClick={onCheckUpdates}>{t('hostTools.checkLecternUpdate')}</button>
      : <CommandLine command={CODEX_UPDATE}/>}
    <button type="button" className="icon-button" aria-label={t('hostTools.dismiss')} title={t('hostTools.dismiss')}
      onClick={() => { dismissed.add(id); setRevision(n => n + 1); }}><X size={14}/></button>
  </div>;
}
