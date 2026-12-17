import { X } from "lucide-react";
import { t } from "../shared/i18n";
import type { Workspace } from "../shared/types";
import type { ConnectionProfile } from "./desktop-state";
import { UsageSettings } from "./UsageSettings";
import "./usage-pane.css";

export function UsagePane({
  platform,
  demo,
  connections,
  workspaces,
  onClose,
}: {
  platform: string;
  demo?: boolean;
  connections: ConnectionProfile[];
  workspaces: Workspace[];
  onClose(): void;
}) {
  return (
    <section className="usage-pane" role="region" aria-label={t("usage.tab")}>
      <div className="usage-pane-scroll">
        <div className="usage-pane-inner pref-section">
          <div className="usage-pane-actions">
            <button type="button" className="icon-button" aria-label={t("app.close")} onClick={onClose}>
              <X size={15} />
            </button>
          </div>
          <UsageSettings platform={platform} demo={demo} connections={connections} workspaces={workspaces} />
        </div>
      </div>
    </section>
  );
}
