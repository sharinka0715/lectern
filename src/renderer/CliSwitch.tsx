import { SHOWN_CLIS, type CliKind } from "../shared/cli-kinds";
import { agentLabel } from "./agents";
import { agentMarks } from "./agent-marks";
import { tip } from "./Tooltip";
import "./sidebar-layout.css";

/** The three CLIs as a segmented control (the merged sidebar's places that list or start one CLI's: the draft, Settings'
 * folders and machines, discovery). `compact`: their marks only, each named in its label and tip. */
export function CliSwitch({ value, onChange, label, compact = false, disabled = false, hint, className = "" }: {
  value: CliKind;
  onChange(next: CliKind): void;
  /** The group's accessible name. */
  label: string;
  compact?: boolean;
  disabled?: boolean;
  /** A CLI's tip line under its name (e.g. that choosing it adds a folder). */
  hint?(cli: CliKind): string | undefined;
  className?: string;
}) {
  return <div className={`segmented cli-switch${compact ? " cli-switch-compact" : ""}${className ? ` ${className}` : ""}`} role="radiogroup" aria-label={label}>
    {SHOWN_CLIS.map(cli => <button key={cli} type="button" role="radio" aria-checked={cli === value} data-agent={cli}
      className={cli === value ? "selected" : ""} disabled={disabled} aria-label={agentLabel(cli)}
      {...compact ? tip(agentLabel(cli), hint?.(cli)) : {}}
      onClick={() => { if (cli !== value) onChange(cli); }}>
      <img src={agentMarks[cli]} alt="" draggable={false} />
      {!compact && <span>{agentLabel(cli)}</span>}
    </button>)}
  </div>;
}
