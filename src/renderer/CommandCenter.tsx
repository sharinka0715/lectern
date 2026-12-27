import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronRight, Folder, Search, Server } from "lucide-react";
import type { Workspace } from "../shared/types";
import { localeTag, t } from "../shared/i18n";
import { highlighted, pickGroups, type PickAction, type PickGroup, type PickItem, type PickSources } from "./command-center";
import { commandKey } from "./conversation-search";
import { agentMarks } from "./agent-marks";
import { workspaceAgent } from "./agents";
import { tip } from "./Tooltip";
import "./command-center.css";

/** Opens the command center, optionally with words already typed (the breadcrumbs' machine and folder). */
export const commandCenterEvent = "lectern-command-center";
export const openCommandCenter = (query = "") => window.dispatchEvent(new CustomEvent(commandCenterEvent, { detail: query }));

const groupLabels = { chats: 'workbench.recentChats', folders: 'workbench.folders', actions: 'workbench.actions' } as const;

function ago(time: number) {
  if (!time) return "";
  const seconds = (time - Date.now()) / 1000, format = new Intl.RelativeTimeFormat(localeTag(), { numeric: "auto" });
  for (const [unit, size] of [["year", 31_536_000], ["month", 2_592_000], ["day", 86_400], ["hour", 3600], ["minute", 60]] as const)
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  return format.format(0, "minute");
}

interface Props {
  sources: Omit<PickSources, "actions">;
  actions: PickAction[] | (() => PickAction[]);
  /** What the box shows: the focused pane's conversation and folder. */
  label: string;
  detail?: string;
  compact?: boolean;
  mac: boolean;
  onOpenChat(workspace: Workspace, sessionId: string): void;
  onOpenFolder(workspace: Workspace): void;
}

/** VS Code's command center: a search box in the middle of the title bar. A click, Ctrl+P (⌘P on macOS) or
 * Ctrl+Shift+P (actions only) opens a quick pick of conversations, folders and actions; arrow keys choose,
 * Enter opens, Esc closes. */
export function CommandCenter({ sources, actions, label, detail, compact = false, mac, onOpenChat, onOpenFolder }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const id = useId();
  const shortcut = mac ? "⌘P" : "Ctrl+P";

  function show(initial = "") {
    if (!open) returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery(initial);
    setActive(0);
    setOpen(true);
    requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
  }
  function close(restore = true) {
    setOpen(false);
    if (restore && returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true });
    returnFocus.current = null;
  }
  const opener = useRef({ show, close, open });
  opener.current = { show, close, open };

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !commandKey(event, "p") || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      if (opener.current.open && !event.shiftKey) opener.current.close();
      else opener.current.show(event.shiftKey ? ">" : "");
    };
    const request = (event: Event) => opener.current.show(String((event as CustomEvent<string>).detail ?? ""));
    window.addEventListener("keydown", key);
    window.addEventListener(commandCenterEvent, request);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener(commandCenterEvent, request); };
  }, []);

  // A click elsewhere or leaving the window closes it, leaving the focus where it went.
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !box.current?.contains(event.target)) opener.current.close(false); };
    const blur = () => opener.current.close(false);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("blur", blur);
    return () => { window.removeEventListener("pointerdown", outside, true); window.removeEventListener("blur", blur); };
  }, [open]);

  const groups: PickGroup[] = useMemo(() => open ? pickGroups(query, { ...sources, actions: typeof actions === "function" ? actions() : actions }) : [], [open, query, sources, actions]);
  const items = groups.flatMap(group => group.items);
  const at = Math.max(0, Math.min(active, items.length - 1));
  useLayoutEffect(() => {
    list.current?.querySelector(`[data-index="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at, open, query]);

  function choose(item: PickItem | undefined) {
    if (!item) return;
    close();
    if (item.kind === "chat") onOpenChat(item.workspace, item.session.id);
    else if (item.kind === "folder") onOpenFolder(item.workspace);
    else item.run();
  }
  function onKeyDown(event: React.KeyboardEvent) {
    const page = 8, last = items.length - 1;
    const next = event.key === "ArrowDown" ? (at + 1) % (last + 1) : event.key === "ArrowUp" ? (at - 1 + last + 1) % (last + 1)
      : event.key === "PageDown" ? Math.min(last, at + page) : event.key === "PageUp" ? Math.max(0, at - page) : -1;
    if (next >= 0 && items.length) { event.preventDefault(); setActive(next); return; }
    if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); choose(items[at]); return; }
    // Not also to the window's own Escape (a file preview closing behind it).
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key === "Tab") event.preventDefault();
  }

  let index = -1;
  return (
    <div className="command-center" data-compact={compact || undefined} ref={box}>
      <button type="button" className="command-center-trigger" aria-label={t('workbench.commandCenter')} aria-haspopup="dialog" aria-expanded={open}
        {...tip(`${t('workbench.commandCenter')} (${shortcut})`, t('workbench.commandCenterTip'))}
        onClick={() => open ? close() : show()}>
        <Search size={compact ? 15 : 14} aria-hidden="true" />
        {!compact && <span className="command-center-label">{label}</span>}
        {!compact && detail && <span className="command-center-detail">{detail}</span>}
      </button>
      {open && (
        <div className="quick-pick" role="dialog" aria-label={t('workbench.commandCenter')}>
          <input ref={input} className="quick-pick-input" role="combobox" aria-expanded="true" aria-controls={id} aria-autocomplete="list"
            aria-activedescendant={items.length ? `${id}-${at}` : undefined} placeholder={t('workbench.commandCenterPlaceholder')}
            value={query} spellCheck={false} onChange={event => { setQuery(event.target.value); setActive(0); }} onKeyDown={onKeyDown} />
          <div className="quick-pick-list" role="listbox" id={id} ref={list} aria-label={t('workbench.commandCenter')}>
            {groups.map(group => (
              <div key={group.id} role="group" aria-label={t(groupLabels[group.id])}>
                <div className="quick-pick-group" aria-hidden="true">{t(groupLabels[group.id])}</div>
                {group.items.map(item => {
                  const n = ++index;
                  return (
                    <div key={item.key} id={`${id}-${n}`} role="option" aria-selected={n === at} data-index={n} data-kind={item.kind}
                      className="quick-pick-item" onPointerMove={() => { if (n !== at) setActive(n); }}
                      onPointerDown={event => event.preventDefault()} onClick={() => choose(item)}>
                      <PickIcon item={item} />
                      <span className="quick-pick-label">
                        {highlighted(item.label, query).map((part, i) => part.hit ? <mark key={i}>{part.text}</mark> : part.text)}
                      </span>
                      {item.kind !== "action" && <span className="quick-pick-detail">{item.detail}</span>}
                      {item.kind === "chat" && <span className="quick-pick-hint">{ago(item.updated)}</span>}
                      {item.kind === "action" && item.hint && <span className="quick-pick-hint">{item.hint}</span>}
                    </div>
                  );
                })}
              </div>
            ))}
            {!items.length && <div className="quick-pick-empty">{t('workbench.noMatches')}</div>}
          </div>
        </div>
      )}
    </div>
  );
}

function PickIcon({ item }: { item: PickItem }) {
  if (item.kind === "chat") return <img className="quick-pick-icon" src={agentMarks[workspaceAgent(item.workspace)]} alt="" draggable={false} />;
  if (item.kind === "folder") return item.workspace.kind === "ssh" ? <Server className="quick-pick-icon" size={15} /> : <Folder className="quick-pick-icon" size={15} />;
  if (item.image) return <img className="quick-pick-icon" src={item.image} alt="" draggable={false} />;
  const Icon = item.icon ?? ChevronRight;
  return <span className="quick-pick-icon"><Icon size={15} /></span>;
}
