import { useLocale } from "./i18n";
import { memo } from "react";
import { Bug, ChartColumn, CircleHelp, MessagesSquare, Settings, Sparkles } from "lucide-react";
import type { AgentKind } from "./desktop-state";
import { SHOWN_CLIS } from "../shared/cli-kinds";
import { agentLabel } from "./agents";
import { agentMarks } from "./agent-marks";
import { tip } from "./Tooltip";
import { agentWords, t } from "../shared/i18n";
import "./activity-bar.css";

/** The views, in order: the CLIs shown so far (a hidden one, Codex CLI, joins SHOWN_CLIS when it has a backend). */
const AGENTS: readonly AgentKind[] = SHOWN_CLIS;

interface Props {
  agent: AgentKind;
  /** The merged sidebar (sidebar-merge.ts): one view, all conversations, instead of a view per CLI. */
  merged?: boolean;
  sidebarOpen: boolean;
  settingsOpen?: boolean;
  usageOpen?: boolean;
  version: string;
  /** A view's icon: shows that CLI's machines and folders in the side bar; the shown one again hides the side bar. */
  onSelect(agent: AgentKind): void;
  /** The merged view's icon: shows or hides the side bar. */
  onAll?(): void;
  onUsage(): void;
  onSettings(): void;
  onGuide(): void;
  onDiagnostics(): void;
  onReleaseNotes(): void;
}

/** The narrow column at the far left, as in VS Code: the side bar's views at the top; usage, settings, the guide,
 * diagnostics, release notes and the app version at the bottom. The views are a vertical tab list (arrow keys move
 * between them). */
export const ActivityBar = memo(function ActivityBar({ agent, merged = false, sidebarOpen, settingsOpen = false, usageOpen = false, version, onSelect, onAll, onUsage, onSettings, onGuide, onDiagnostics, onReleaseNotes }: Props) {
  useLocale();
  return (
    <nav className="activity-bar" aria-label={t('workbench.activityBar')}>
      {merged ? <div className="activity-bar-views" role="tablist" aria-orientation="vertical" aria-label={t('app.agentTabs')}>
        <button type="button" role="tab" className="activity-bar-item all-chats-view" aria-selected data-open={sidebarOpen || undefined}
          aria-label={t('merged.allChats')} {...tip(t('merged.allChats'), t('merged.allChatsHelp'))} onClick={onAll}>
          <MessagesSquare size={21} aria-hidden="true" />
          <span className="activity-bar-label">{t('merged.allChats')}</span>
        </button>
      </div> : <div className="activity-bar-views agent-tabs" role="tablist" aria-orientation="vertical" aria-label={t('app.agentTabs')}
        onKeyDown={event => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          const next = AGENTS[(AGENTS.indexOf(agent) + (event.key === "ArrowDown" ? 1 : AGENTS.length - 1)) % AGENTS.length];
          onSelect(next);
          requestAnimationFrame(() => (event.currentTarget.querySelector(`[data-agent="${next}"]`) as HTMLElement | null)?.focus());
        }}>
        {AGENTS.map(item => (
          <button key={item} type="button" role="tab" className="activity-bar-item agent-tab" data-agent={item}
            aria-selected={agent === item} data-open={agent === item && sidebarOpen || undefined} tabIndex={agent === item ? 0 : -1}
            aria-label={agentLabel(item)} {...tip(agentLabel(item), t('app.agentTabHelp', agentWords(item)))}
            onClick={() => onSelect(item)}>
            <img src={agentMarks[item]} alt="" draggable={false} />
            {/* The name as text too (screen readers read the label; the text is for tools that read the tab's text). */}
            <span className="activity-bar-label">{agentLabel(item)}</span>
          </button>
        ))}
      </div>}
      <div className="activity-bar-bottom">
        <button type="button" className="activity-bar-item activity-bar-utility" data-open={usageOpen || undefined}
          aria-label={t('usage.tab')} {...tip(t('usage.tab'), t('app.usageTitle'))}
          onClick={onUsage}><ChartColumn size={20} /></button>
        <button type="button" className="activity-bar-item activity-bar-utility" data-open={settingsOpen || undefined}
          aria-label={t('app.settingsTitle')} {...tip(t('app.settings'), t('app.settingsTitle'))}
          onClick={onSettings}><Settings size={21} /></button>
        <button type="button" className="activity-bar-item" aria-label={t('app.guide')} {...tip(t('app.guide'))}
          onClick={onGuide}><CircleHelp size={21} /></button>
        <button type="button" className="activity-bar-item" aria-label={t('app.diagnostics')} {...tip(t('app.diagnostics'), t('app.diagnosticsTitle'))}
          onClick={onDiagnostics}><Bug size={21} /></button>
        <button type="button" className="activity-bar-item" aria-label={t('app.releaseNotes')}
          {...tip(t('app.releaseNotes'), [t('app.releaseNotesTitle'), version && t('workbench.versionTip', { version })].filter(Boolean).join("\n"))}
          onClick={onReleaseNotes}><Sparkles size={20} /></button>
        {version && <button type="button" className="activity-bar-version" aria-label={t('workbench.versionTip', { version })}
          {...tip(t('workbench.versionTip', { version }), t('app.releaseNotesTitle'))}
          onClick={onReleaseNotes}><span>v{version}</span></button>}
      </div>
    </nav>
  );
});
