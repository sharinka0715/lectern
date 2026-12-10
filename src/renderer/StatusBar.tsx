import type { MouseEvent, ReactNode } from "react";
import { ChevronsRightLeft } from "lucide-react";
import type { AgentKind } from "./desktop-state";
import { agentMarks } from "./agent-marks";
import { tip } from "./Tooltip";
import { cliName, t } from "../shared/i18n";
import "./status-bar.css";

/** The status bar along the bottom of the window. Its items belong to the focused pane, which renders them
 * here (workbench-slots.tsx): with two panes it follows the focus. */
export function StatusBar({ slot }: { slot(element: HTMLElement | null): void }) {
  return <footer className="status-bar" aria-label={t('workbench.statusBar')} ref={slot} />;
}

/** "2.1.330 (Claude Code)" → "2.1.330". */
export const versionNumber = (version?: string) => version?.match(/\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?/)?.[0];

/** The remote block's colour: the machine's or the conversation's state. */
export type RemoteTone = "ok" | "waiting" | "error" | "problem" | "disconnected";

interface Props {
  machine: string;
  remote: boolean;
  tone: RemoteTone;
  /** The state shown in the block (the `.connection-status` element: dot and label). */
  state: ReactNode;
  /** More about the state for the block's hover card (why the machine cannot be reached); none while the state
   * element carries its own tooltip (background work). */
  detail?: string | false;
  agent: AgentKind;
  version?: string;
  /** The machine's connection actions (the sidebar's machine menu, with a retry when it has trouble). */
  onMachine(event: MouseEvent<HTMLButtonElement>): void;
  /** The right side: the conversation's telemetry. */
  children?: ReactNode;
}

/** The focused pane's items: on the left its machine and its state (VS Code's remote indicator), then the CLI with
 * its version; on the right what the CLI reports about the conversation. */
export function StatusBarItems({ machine, remote, tone, state, detail, agent, version, onMachine, children }: Props) {
  const cli = cliName(agent), name = remote ? t('workbench.remoteSsh', { name: machine }) : machine;
  return (
    <>
      <div className="status-bar-start">
        <button type="button" className="status-remote" data-remote={remote || undefined} data-tone={tone} aria-haspopup="menu"
          {...detail !== false && tip(t('workbench.remoteTip', { name: machine }), detail)} onClick={onMachine}>
          <ChevronsRightLeft size={14} aria-hidden="true" /><span className="status-remote-name">{name}</span>{state}
        </button>
        <span className="status-item status-cli" data-agent={agent}
          {...tip(version ? t('workbench.cliVersionTip', { cli, version }) : t('workbench.cliVersionUnknown', { cli }))}>
          <img src={agentMarks[agent]} alt="" draggable={false} />
          <span>{version ? t('workbench.cliVersion', { cli, version }) : cli}</span>
        </span>
      </div>
      <div className="status-bar-end">{children}</div>
    </>
  );
}
