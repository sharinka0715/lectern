import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { t, type MessageKey } from "../shared/i18n";
import { prefersReducedMotion } from "./content-fade";

/** The guide (locales/help.ts): five groups of sections, and how many rows each section has. A row is
 *  help.<section><n> (what you want to do) and help.<section><n>How (how), one or two sentences. */
const GUIDE: readonly { group: MessageKey; sections: readonly (readonly [string, number])[] }[] = [
  { group: 'help.groupStart', sections: [['start', 4], ['window', 4]] },
  { group: 'help.groupChats', sections: [['typing', 4], ['replies', 4], ['asks', 3], ['rewind', 4]] },
  { group: 'help.groupMulti', sections: [['tabs', 4], ['side', 4]] },
  { group: 'help.groupConnect', sections: [['remote', 3], ['clis', 6]] },
  { group: 'help.groupMore', sections: [['quit', 3], ['keys', 9]] },
];
const key = (name: string) => `help.${name}` as MessageKey;
const mod = typeof navigator !== "undefined" && /Mac/.test(navigator.platform) ? "⌘" : "Ctrl";

/** A row's text with what is in backticks drawn as key caps. */
function keyed(text: string): ReactNode[] {
  return text.split("`").map((part, i) => i % 2 ? <kbd key={i}>{part}</kbd> : part);
}

export function HelpDialog({ onClose }: { onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [current, setCurrent] = useState(GUIDE[0].sections[0][0]);
  /** The section a contents entry scrolled to: it stays current until the reader scrolls by hand (the last
   *  sections are too short to reach the top). */
  const pinned = useRef<string>(undefined);
  useEffect(() => {
    const box = ref.current!;
    box.showModal();
    // The dialog itself takes the focus, not its close button (no ring); Tab reaches the contents.
    box.focus();
    let frame = 0;
    const update = () => {
      frame = 0;
      if (pinned.current) return setCurrent(pinned.current);
      const header = box.querySelector<HTMLElement>(":scope > .modal-header");
      const line = box.getBoundingClientRect().top + (header?.offsetHeight ?? 0) + 12;
      const sections = [...box.querySelectorAll<HTMLElement>(".help-sections > section")];
      let shown = sections[0]?.dataset.section;
      for (const section of sections) if (section.getBoundingClientRect().top <= line) shown = section.dataset.section;
      if (box.scrollTop > 0 && box.scrollTop + box.clientHeight >= box.scrollHeight - 2) shown = sections.at(-1)?.dataset.section;
      if (shown) setCurrent(shown);
    };
    const scrolled = () => { frame ||= requestAnimationFrame(update); };
    const byHand = () => { pinned.current = undefined; };
    box.addEventListener("scroll", scrolled, { passive: true });
    for (const name of ["wheel", "keydown", "pointerdown", "touchstart"]) box.addEventListener(name, byHand, { passive: true });
    return () => {
      box.removeEventListener("scroll", scrolled);
      for (const name of ["wheel", "keydown", "pointerdown", "touchstart"]) box.removeEventListener(name, byHand);
      cancelAnimationFrame(frame);
    };
  }, []);
  const go = (id: string) => {
    const box = ref.current, section = box?.querySelector<HTMLElement>(`[data-section="${id}"]`);
    if (!box || !section) return;
    const header = box.querySelector<HTMLElement>(":scope > .modal-header");
    const top = box.scrollTop + section.getBoundingClientRect().top - box.getBoundingClientRect().top - (header?.offsetHeight ?? 0) - 2;
    pinned.current = id;
    setCurrent(id);
    box.scrollTo({ top, behavior: prefersReducedMotion() ? "auto" : "smooth" });
  };
  return (
    <dialog
      ref={ref}
      onCancel={onClose}
      className="modal help-modal"
      aria-labelledby="help-title"
      // Read-only: a click outside closes it like Esc.
      closedby="any"
      tabIndex={-1}
    >
      <div className="modal-header">
        <h2 id="help-title">{t('app.guide')}</h2>
        <button className="icon-button" onClick={onClose} aria-label={t('app.close')}>
          <X size={15} />
        </button>
      </div>
      <div className="help-layout">
        <nav className="help-toc" aria-label={t('help.contents')}>
          {GUIDE.map(({ group, sections }) => <div key={group} className="help-toc-group">
            <small>{t(group)}</small>
            {sections.map(([id]) => <button key={id} type="button" aria-current={current === id ? "true" : undefined}
              onClick={() => go(id)}>{t(key(`${id}Title`))}</button>)}
          </div>)}
        </nav>
        <div className="help-sections">
          {GUIDE.flatMap(({ sections }) => sections).map(([id, rows]) => <section key={id} data-section={id} aria-labelledby={`help-${id}`}>
            <h3 id={`help-${id}`}>{t(key(`${id}Title`))}</h3>
            <dl className="help-rows">
              {Array.from({ length: rows }, (_, i) => <div key={i}>
                <dt>{t(key(`${id}${i + 1}`))}</dt>
                <dd>{keyed(t(key(`${id}${i + 1}How`), { mod }))}</dd>
              </div>)}
            </dl>
          </section>)}
        </div>
      </div>
      <div className="modal-footer">
        <div className="spacer" />
        <button className="primary-button" onClick={onClose}>
          {t('app.gotIt')}
        </button>
      </div>
    </dialog>
  );
}
