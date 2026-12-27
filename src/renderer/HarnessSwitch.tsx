import type { MouseEventHandler } from "react";
import { Layers, Ellipsis, Plus } from "lucide-react";
import type { CliKind } from "../shared/cli-kinds";
import { cliName, t } from "../shared/i18n";
import { tip } from "./Tooltip";
import "./harness.css";

export type HarnessView = CliKind | "all";
const views: readonly HarnessView[] = ["all", "claude", "agy", "codex"];
const shortLabel = (id: HarnessView) =>
  id === "all" ? t("workbench.harnessAll")
  : id === "claude" ? "Claude"
  : id === "agy" ? "Antigravity"
  : "Codex";
const fullLabel = (id: HarnessView) =>
  id === "all" ? t("workbench.harnessAllTip") : cliName(id);

export function HarnessSwitch({ value, marks, onSelect, onNew, onMore, newShortcut }: {
  value: HarnessView;
  marks: Record<CliKind, string | undefined>;
  onSelect(view: HarnessView): void;
  onNew(): void;
  onMore: MouseEventHandler<HTMLButtonElement>;
  newShortcut?: string;
}) {
  return (
    <div className="hs-top">
      <div
        className="hs-views"
        role="radiogroup"
        aria-label={t("workbench.sidebarView")}
        onKeyDown={event => {
          const i = views.indexOf(value), n = views.length;
          const next = ({
            ArrowLeft: (i + n - 1) % n,
            ArrowRight: (i + 1) % n,
            ArrowUp: (i + n - 1) % n,
            ArrowDown: (i + 1) % n,
            Home: 0,
            End: n - 1,
          } as Record<string, number>)[event.key];
          if (next === undefined) return;
          event.preventDefault();
          event.currentTarget.querySelectorAll("button")[next]?.focus();
          if (i !== next) onSelect(views[next]);
        }}
      >
        {views.map(id => {
          const label = fullLabel(id);
          return (
            <button
              key={id}
              className="hs-view"
              type="button"
              data-view={id}
              role="radio"
              aria-checked={id === value}
              tabIndex={id === value ? 0 : -1}
              aria-label={label}
              {...tip(label)}
              onClick={() => { if (id !== value) onSelect(id); }}
            >
              {id === "all"
                ? <Layers aria-hidden="true" strokeWidth={1.8} />
                : <img draggable={false} src={marks[id]} alt="" />}
              <span className="hs-label" aria-hidden="true">{shortLabel(id)}</span>
            </button>
          );
        })}
      </div>
      <div className="hs-actions">
        <button
          type="button"
          className="new-chat-button"
          aria-label={t("app.newChatButton")}
          {...tip(t("app.newChatButton"), newShortcut)}
          onClick={onNew}
        >
          <Plus size={16} />
        </button>
        <button
          type="button"
          aria-label={t("workbench.moreActions")}
          aria-haspopup="menu"
          {...tip(t("workbench.moreActions"))}
          onClick={onMore}
        >
          <Ellipsis size={16} />
        </button>
      </div>
    </div>
  );
}
