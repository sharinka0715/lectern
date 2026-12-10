import { Fragment, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, Loader2 } from 'lucide-react';
import { t } from '../../shared/i18n';
import { DEFAULT_FONT_MONO, DEFAULT_FONT_SANS, type FontSlot } from '../../shared/theme/fonts';
import { fontGroups, type FontList } from './local-fonts';

const slots = {
  customUiFont: { label: 'theme.uiFont', standard: 'theme.defaultUiFont', stack: DEFAULT_FONT_SANS, monoFirst: false },
  customMonoFont: { label: 'theme.monoFont', standard: 'theme.defaultMonoFont', stack: DEFAULT_FONT_MONO, monoFirst: true },
} as const;
export const fontSlotLabel = (slot: FontSlot) => t(slots[slot].label);

/** A family drawn in itself; Lectern's fonts draw what it lacks (as in the interface). */
const drawnIn = (family: string, stack: string) => family ? `"${family}", ${stack}` : stack;

interface Props {
  slot: FontSlot;
  /** The chosen family; empty for the default's. */
  value: string;
  list: FontList;
  onChange(family: string): void;
}

/** One custom font: a button showing the family in itself, opening a searchable list of the installed families (each in
 * itself; for code, the monospaced ones first) with the default on top. Only a listed family can be chosen. */
export function FontPicker({ slot, value, list, onChange }: Props) {
  const { label, standard, stack, monoFirst } = slots[slot];
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  /** The highlighted row; null: the chosen family's. */
  const [active, setActive] = useState<number | null>(null);
  const trigger = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null), listbox = useRef<HTMLDivElement>(null);
  const id = useId();
  const groups = useMemo(() => open && list.status === 'ready' ? fontGroups(list.fonts, query, monoFirst) : [],
    [open, list, query, monoFirst]);
  // The default first while nothing is searched, then the families: one index across the groups.
  const items = [...(query.trim() ? [] : ['']), ...groups.flatMap(group => group.fonts.map(font => font.family))];
  const at = Math.max(0, Math.min(active ?? items.indexOf(value), items.length - 1));

  // Under the button (above it when there is more room there), right edges aligned; it follows Settings as it scrolls. Its
  // size is set here, not measured: React may draw it open before the browser shows it.
  useLayoutEffect(() => {
    const popup = menu.current, button = trigger.current;
    if (!open || !popup || !button) return;
    const place = () => {
      const box = button.getBoundingClientRect(), width = Math.min(340, innerWidth - 16), height = Math.min(380, innerHeight - 16);
      const below = innerHeight - box.bottom - 8 >= height || innerHeight - box.bottom >= box.top;
      Object.assign(popup.style, { width: `${width}px`, height: `${height}px`,
        top: `${Math.max(8, below ? box.bottom + 4 : box.top - 4 - height)}px`,
        left: `${Math.max(8, Math.min(box.right - width, innerWidth - width - 8))}px` });
    };
    place();
    input.current?.focus({ preventScroll: true });
    const scrolled = (event: Event) => { if (!(event.target instanceof Node && popup.contains(event.target))) place(); };
    window.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', place);
    return () => { window.removeEventListener('scroll', scrolled, true); window.removeEventListener('resize', place); };
  }, [open]);
  useLayoutEffect(() => {
    if (open) listbox.current?.querySelector(`[data-index="${at}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, at, list]);

  function choose(family: string | undefined) {
    if (family === undefined) return;
    if (family !== value) onChange(family);
    if (menu.current?.matches(':popover-open')) menu.current.hidePopover();
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const last = items.length - 1, page = 8;
    const next = event.key === 'ArrowDown' ? Math.min(last, at + 1) : event.key === 'ArrowUp' ? Math.max(0, at - 1)
      : event.key === 'PageDown' ? Math.min(last, at + page) : event.key === 'PageUp' ? Math.max(0, at - page) : -1;
    if (next >= 0) { event.preventDefault(); setActive(next); return; }
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); choose(items[at]); }
    // Escape closes it as a popover, before the Settings dialog.
  }

  let index = -1;
  const option = (family: string) => {
    const n = ++index;
    return <div key={family || ' default'} id={`${id}-${n}`} role="option" aria-selected={n === at} data-index={n}
      data-family={family} data-chosen={family === value || undefined} className="font-picker-option"
      onPointerMove={() => { if (n !== at) setActive(n); }} onClick={() => choose(family)}>
      <span className="font-picker-name" style={{ fontFamily: drawnIn(family, stack) }}>{family || t(standard)}</span>
      {family === value && <Check size={15} aria-hidden="true" />}
    </div>;
  };
  const opened = (opening: boolean) => {
    setOpen(opening);
    if (opening) { setQuery(''); setActive(null); }
  };
  const left = (to: EventTarget | null) => !(to instanceof Node && (menu.current?.contains(to) || to === trigger.current));
  return <div className="theme-font-setting" data-font-slot={slot}>
    <span id={`${id}-label`}>{t(label)}</span>
    <button ref={trigger} type="button" className="font-picker-trigger" popoverTarget={`${id}-menu`} aria-haspopup="dialog"
      aria-expanded={open} aria-labelledby={`${id}-label ${id}-value`}>
      <span id={`${id}-value`} className="font-picker-value" style={{ fontFamily: drawnIn(value, stack) }}>{value || t(standard)}</span>
      <ChevronDown size={14} aria-hidden="true" />
    </button>
    <div ref={menu} id={`${id}-menu`} popover="auto" role="dialog" aria-label={t(label)} className="font-picker"
      data-open={open || undefined} onBeforeToggle={event => opened(event.newState === 'open')}
      // Shown now: the search box can take the focus (not while the popover was still hidden).
      onToggle={event => { if (event.newState === 'open') input.current?.focus({ preventScroll: true }); }}
      // The search box keeps the focus through clicks on rows, headings and the scroll bar.
      onMouseDown={event => { if (event.target !== input.current) event.preventDefault(); }}
      onBlur={event => { if (left(event.relatedTarget) && menu.current?.matches(':popover-open')) menu.current.hidePopover(); }}>
      {open && <>
        <input ref={input} className="font-picker-search" role="combobox" aria-expanded="true" aria-controls={`${id}-list`}
          aria-autocomplete="list" aria-activedescendant={items.length ? `${id}-${at}` : undefined} aria-label={t('theme.searchFonts')}
          placeholder={t('theme.searchFonts')} value={query} spellCheck={false} onKeyDown={onKeyDown}
          onChange={event => { setQuery(event.target.value); setActive(0); }} />
        <div ref={listbox} id={`${id}-list`} role="listbox" aria-label={t(label)} className="font-picker-list">
          {!query.trim() && option('')}
          {groups.map(group => group.mono === undefined ? <Fragment key="all">{group.fonts.map(font => option(font.family))}</Fragment>
            : <div key={String(group.mono)} role="group" aria-label={t(group.mono ? 'theme.monoFamilies' : 'theme.otherFamilies')}>
              <div className="font-picker-group" aria-hidden="true">{t(group.mono ? 'theme.monoFamilies' : 'theme.otherFamilies')}</div>
              {group.fonts.map(font => option(font.family))}
            </div>)}
          {list.status === 'loading' && <div className="font-picker-note" role="status">
            <Loader2 size={14} className="rotating" aria-hidden="true" />{t('theme.readingFonts')}</div>}
          {list.status === 'failed' && <div className="font-picker-note" role="alert">{t('theme.fontsUnavailable')}</div>}
          {list.status === 'ready' && !items.length && <div className="font-picker-note">{t('theme.noFontMatches')}</div>}
        </div>
      </>}
    </div>
  </div>;
}
