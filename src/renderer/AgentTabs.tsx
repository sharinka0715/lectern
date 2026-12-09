import type { AgentKind } from "./desktop-state";
import { agentLabel } from "./agents";
import { t } from "../shared/i18n";

const AGENTS: AgentKind[] = ["claude", "agy"];

/** The sidebar's tabs above "new chat": Claude Code's machines and folders, or Antigravity's. Arrow keys move
 * between them as in any tab list. */
export function AgentTabs({ value, onChange }: { value: AgentKind; onChange(next: AgentKind): void }) {
  return <div className="agent-tabs" role="tablist" aria-label={t('app.agentTabs')}
    onKeyDown={event => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const next = AGENTS[(AGENTS.indexOf(value) + (event.key === "ArrowRight" ? 1 : AGENTS.length - 1)) % AGENTS.length];
      onChange(next);
      requestAnimationFrame(() => (event.currentTarget.querySelector(`[data-agent="${next}"]`) as HTMLElement | null)?.focus());
    }}>
    {AGENTS.map(agent => <button key={agent} type="button" role="tab" className="agent-tab" data-agent={agent}
      aria-selected={value === agent} tabIndex={value === agent ? 0 : -1} title={t(agent === "agy" ? 'app.agentTabAgyHelp' : 'app.agentTabClaudeHelp')}
      onClick={() => onChange(agent)}>{agentLabel(agent)}</button>)}
  </div>;
}
