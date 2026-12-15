import { useEffect, useRef, useState } from "react";
import { MessagesSquare } from "lucide-react";
import { SHOWN_CLIS } from "../shared/cli-kinds";
import { t } from "../shared/i18n";
import { agentMarks } from "./agent-marks";
import type { SidebarLayout } from "./desktop-state";
import "./sidebar-layout.css";

/**
 * The first launch's question, and the first after an update from a version without the choice: how the sidebar shows
 * the CLIs' conversations (desktop-state's sidebarLayout). Two cards, separate already picked; no way out but OK (Esc
 * does nothing). Asked before anything else that comes up by itself at launch (App.tsx layoutAsked).
 */
export function SidebarLayoutPrompt({ onChoose }: { onChoose(layout: SidebarLayout): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const chosen = useRef(false);
  const [choice, setChoice] = useState<SidebarLayout>("separate");
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    // OK first (Enter answers with the card picked), not the first card's radio with its focus ring.
    element.querySelector<HTMLElement>("[data-initial-focus]")?.focus();
    // Chromium closes a modal dialog on a second Esc even while its cancel is refused: shown again until answered.
    const reopen = () => { if (!chosen.current && element.isConnected && !element.open) element.showModal(); };
    element.addEventListener("close", reopen);
    return () => { element.removeEventListener("close", reopen); element.close(); };
  }, []);
  const choose = () => { chosen.current = true; onChoose(choice); };
  return <dialog ref={dialog} className="modal sidebar-layout-prompt" aria-labelledby="sidebar-layout-title" aria-describedby="sidebar-layout-intro"
    onCancel={event => event.preventDefault()}
    onKeyDown={event => { if (event.key === "Escape") event.preventDefault(); }}>
    <div className="modal-header">
      <h2 id="sidebar-layout-title">{t('merged.promptTitle')}</h2>
    </div>
    <p className="modal-description" id="sidebar-layout-intro">{t('merged.promptIntro')}</p>
    <div className="layout-choices" role="radiogroup" aria-label={t('merged.layout')}>
      {(["separate", "merged"] as const).map(layout => <label key={layout} className="layout-choice" data-layout={layout}
        data-selected={choice === layout || undefined}>
        <input type="radio" name="sidebar-layout" value={layout} checked={choice === layout} onChange={() => setChoice(layout)} />
        <LayoutSketch layout={layout} />
        <strong>{t(layout === "separate" ? 'merged.layoutSeparate' : 'merged.layoutMerged')}</strong>
        <span>{t(layout === "separate" ? 'merged.promptSeparate' : 'merged.promptMerged')}</span>
      </label>)}
    </div>
    <div className="modal-footer">
      <span className="layout-later">{t('merged.promptLater')}</span>
      <div className="spacer" />
      <button type="button" className="primary-button" data-initial-focus onClick={choose}>{t('merged.promptConfirm')}</button>
    </div>
  </dialog>;
}

/** A small sidebar drawn in the page (no picture): the activity bar's views and a machine, folder and three
 * conversations; merged, one view and each conversation led by its CLI's mark, the CLIs mixed by time. */
function LayoutSketch({ layout }: { layout: SidebarLayout }) {
  const merged = layout === "merged";
  const chats = merged ? (["claude", "codex", "agy"] as const) : (["claude", "claude", "claude"] as const);
  return <div className="layout-sketch" aria-hidden="true">
    <div className="sketch-bar">
      {merged ? <span className="sketch-view on"><MessagesSquare size={13} /></span>
        : SHOWN_CLIS.map((cli, index) => <span key={cli} className={`sketch-view${index ? "" : " on"}`}><img src={agentMarks[cli]} alt="" draggable={false} /></span>)}
    </div>
    <div className="sketch-side">
      <span className="sketch-line sketch-machine" />
      <span className="sketch-line sketch-folder" />
      <span className="sketch-chats">
        {chats.map((cli, index) => <span key={index} className="sketch-chat">
          {merged && <img src={agentMarks[cli]} alt="" draggable={false} />}
          <span className="sketch-knot" />
          <span className="sketch-line" style={{ width: `${[72, 58, 64][index]}%` }} />
        </span>)}
      </span>
      {!merged && <span className="sketch-line sketch-folder" />}
    </div>
  </div>;
}
