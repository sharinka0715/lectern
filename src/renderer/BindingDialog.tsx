import { useEffect, useRef } from "react";
import { Link2, Terminal, X } from "lucide-react";
import type { WorkspaceDiscovery } from "../shared/types";
import { t } from "../shared/i18n";
import { rich } from "./i18n";
import { useAgentWords } from "./agents";

/** Bind a running tmux pane to the focused pane's conversation (the command center's 绑定 tmux). */
export function BindingDialog({
  discovery,
  current,
  busy,
  onClose,
  onBind,
}: {
  discovery?: WorkspaceDiscovery;
  current: string;
  busy: boolean;
  onClose(): void;
  onBind(id: string): Promise<void>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const words = useAgentWords();
  useEffect(() => {
    ref.current?.showModal();
    // The dialog itself takes the focus, not its close button (no ring); Tab reaches the first pane.
    ref.current?.focus();
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={onClose}
      className="modal binding-dialog"
      aria-labelledby="binding-title"
      // Nothing typed here: a click outside closes it like Esc.
      closedby="any"
      tabIndex={-1}
    >
      <div className="modal-header">
        <h2 id="binding-title">{t('app.bindTitle')}</h2>
        <button className="icon-button" onClick={onClose} aria-label={t('app.close')}>
          <X size={15} />
        </button>
      </div>
      <p className="modal-description">
        {t('app.bindIntro', words)}
      </p>
      <div className="binding-list">
        {discovery?.panes
          .filter((pane) => pane.active)
          .map((pane) => (
            <button
              disabled={busy || !current}
              key={pane.id}
              onClick={() => void onBind(pane.id)}
            >
              <Terminal size={18} />
              <span>
                <strong>
                  {pane.sessionName}
                  <code>{pane.id}</code>
                </strong>
                <small>{pane.cwd}</small>
                <small>
                  {pane.command}
                  {pane.sessionId ? ` · ${pane.sessionId.slice(0, 8)}` : ""}
                </small>
              </span>
              <Link2 size={16} />
            </button>
          ))}
        {!discovery?.panes.some((pane) => pane.active) && (
          <p className="empty-binding">
            {rich('app.noPanes', { command: <code>{t('app.bindCommand')}</code> }, words)}
          </p>
        )}
      </div>
    </dialog>
  );
}
