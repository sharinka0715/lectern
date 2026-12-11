import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { t } from '../shared/i18n';
import { commandKey, conversationText, findMatches, foldsAround, nextFrom, paintMatches, type ConversationText } from './conversation-search';
import { tip } from './Tooltip';
import { useEntrance } from './entrance';
import './conversation-search.css';

interface Props {
  /** The scrolling conversation: its text is searched, and searched again when it changes. */
  viewport: HTMLElement;
  /** Bumped by each Ctrl+F / ⌘F: the box takes the focus and selects its text. */
  focusRequest: number;
  /** The text selected in the conversation when the search opened. */
  seed?: string;
  hasOlder: boolean;
  loadingEarlier: boolean;
  loadEarlier(): void;
  /** The part of the conversation not under the input area, as viewport coordinates. */
  visible(): { top: number; bottom: number };
  /** Scroll a match into view, below `top` (the search bar's bottom edge). */
  reveal(range: Range, top: number): void;
  onClose(): void;
}

interface Found { ranges: Range[]; more: boolean; index: number }
const NONE: Found = { ranges: [], more: false, index: -1 };
/** At most this often while the conversation keeps changing (a reply streaming in); a long one, whose
 * reading takes longer, is read again less often (at most an eighth of the time spent reading it). */
const REFRESH_MS = 200;
const REFRESH_SHARE = 8;
/** "Body only", as last set in any pane's search: on until the reader turns it off (for this run). */
let lastBodyOnly = true;

/** Where a match is on screen: inside a closed group, the group's row. */
function matchBox(range: Range) {
  const box = range.getBoundingClientRect();
  return box.width || box.height ? box : foldsAround(range)[0]?.getBoundingClientRect();
}

/** The first match in view; else the nearest one above it (older messages), else the first below. */
function inView(ranges: readonly Range[], top: number, bottom: number) {
  const boxes = ranges.map(matchBox);
  const shown = boxes.findIndex(box => box && box.bottom > top && box.top < bottom);
  if (shown >= 0) return shown;
  for (let index = boxes.length - 1; index >= 0; index--) if (boxes[index] && boxes[index]!.bottom <= top) return index;
  return Math.max(0, boxes.findIndex(box => box && box.top >= bottom));
}

/** The conversations whose search bar has played its entrance. The bar is mounted again when its tab shows again
 * (the transcript renders it only with its scrolling box, whose ref is let go while hidden): not a new opening. */
const enteredBars = new WeakSet<HTMLElement>();

export function ConversationSearch({ viewport, focusRequest, seed, hasOlder, loadingEarlier, loadEarlier, visible, reveal, onClose: close }: Props) {
  // What the box shows, and what is searched: not the letters of an input method still composing.
  const [query, setQuery] = useState(seed ?? '');
  const [term, setTerm] = useState(seed ?? '');
  const [found, setFoundState] = useState<Found>(NONE);
  const [bodyOnly, setBodyOnly] = useState(lastBodyOnly);
  const current = useRef<Found>(NONE);
  const bar = useRef<HTMLDivElement>(null);
  // Rendered only while open: its entrance plays when it opens, not when its tab shows again.
  useEntrance(bar, true, !enteredBars.has(viewport));
  useEffect(() => { enteredBars.add(viewport); }, [viewport]);
  const onClose = () => { enteredBars.delete(viewport); close(); };
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  // The conversation's text, read again after it changes.
  const text = useRef<ConversationText | undefined>(undefined);
  const owner = useRef({});
  const refreshTimer = useRef<number | undefined>(undefined);
  const refreshGap = useRef(REFRESH_MS);
  const props = useRef({ visible, reveal, term, bodyOnly });
  props.current = { visible, reveal, term, bodyOnly };

  const setFound = (next: Found) => {
    current.current = next;
    setFoundState(next);
    paintMatches(owner.current, next.ranges, next.ranges[next.index]);
  };
  const read = () => {
    text.current ??= conversationText(viewport, props.current.bodyOnly);
    return findMatches(text.current, props.current.term);
  };
  /** Show match `index`: open the groups folding it, then scroll it into view. */
  const show = (next: Found) => {
    setFound(next);
    const range = next.ranges[next.index];
    if (!range) return;
    for (const fold of foldsAround(range)) fold.open = true;
    props.current.reveal(range, (bar.current?.getBoundingClientRect().bottom ?? 0) + 8);
  };
  /** The conversation changed: the same match stays current (or the next one after where it was), nothing scrolls. */
  const refresh = () => {
    window.clearTimeout(refreshTimer.current);
    refreshTimer.current = undefined;
    const before = current.current.ranges[current.current.index], started = performance.now();
    const { ranges, more } = read();
    refreshGap.current = Math.max(REFRESH_MS, (performance.now() - started) * REFRESH_SHARE);
    setFound({ ranges, more, index: !ranges.length ? -1 : before ? nextFrom(ranges, before) : 0 });
  };
  /** The next (1) or previous (-1) match, round the ends. */
  const step = (delta: number) => {
    if (!text.current && props.current.term.trim()) refresh();
    const { ranges, more, index } = current.current;
    if (!ranges.length) return;
    show({ ranges, more, index: index < 0 ? (delta > 0 ? 0 : ranges.length - 1) : (index + delta + ranges.length) % ranges.length });
  };

  // A new term: the match in view (else the nearest one above it) becomes current and shows.
  useEffect(() => {
    if (!term.trim()) { setFound(NONE); return; }
    const { ranges, more } = read();
    const { top, bottom } = props.current.visible();
    const below = Math.max(top, bar.current?.getBoundingClientRect().bottom ?? top);
    show({ ranges, more, index: ranges.length ? inView(ranges, below, bottom) : -1 });
  }, [term]);

  // "Body only" turned on or off: the same match stays current, else the next one after it, and shows.
  const scoped = useRef(bodyOnly);
  useEffect(() => {
    if (scoped.current === bodyOnly) return;
    scoped.current = lastBodyOnly = bodyOnly;
    text.current = undefined;
    if (!props.current.term.trim()) return;
    const before = current.current.ranges[current.current.index];
    const { ranges, more } = read();
    show({ ranges, more, index: !ranges.length ? -1 : before ? nextFrom(ranges, before) : 0 });
  }, [bodyOnly]);

  // The conversation changes (a reply streams in, earlier messages load, a block opens): search it again.
  useEffect(() => {
    const observer = new MutationObserver(() => {
      text.current = undefined;
      if (refreshTimer.current === undefined && props.current.term.trim()) refreshTimer.current = window.setTimeout(refresh, refreshGap.current);
    });
    observer.observe(viewport, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['open', 'hidden', 'data-leaving', 'aria-hidden'] });
    return () => { observer.disconnect(); window.clearTimeout(refreshTimer.current); paintMatches(owner.current, []); };
  }, [viewport]);

  // Each Ctrl+F / ⌘F: the box takes the focus with its text selected; text selected in the
  // conversation replaces it (selected once the box shows it).
  const selectShown = useRef(false);
  useLayoutEffect(() => {
    if (seed && seed !== input.current?.value) { setQuery(seed); setTerm(seed); selectShown.current = true; return; }
    input.current?.focus();
    input.current?.select();
  }, [focusRequest]);
  useLayoutEffect(() => {
    if (!selectShown.current) return;
    selectShown.current = false;
    input.current?.focus();
    input.current?.select();
  }, [query]);

  // The activity card at the top right moves down below the bar (activity-float.css).
  useLayoutEffect(() => {
    const element = bar.current, area = element?.parentElement;
    if (!element || !area) return;
    const fit = () => area.style.setProperty('--search-height', `${element.offsetHeight + 8}px`);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => { observer.disconnect(); area.style.removeProperty('--search-height'); };
  }, []);

  // F3 and ⌘G / Ctrl+G (with Shift: back) step through the matches wherever the focus is in this pane.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector('dialog[open]') || bar.current?.closest('.desk-pane')?.getAttribute('data-active') === 'false') return;
      if (!(event.key === 'F3' && !event.ctrlKey && !event.metaKey && !event.altKey) && !commandKey(event, 'g')) return;
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  const total = found.ranges.length, none = !total && !!term.trim();
  const count = total ? t('composer.searchCount', { current: found.index + 1, total: `${total}${found.more ? '+' : ''}` }) : none ? t('composer.searchNone') : '';
  const stop = (event: { preventDefault(): void; stopPropagation(): void }) => { event.preventDefault(); event.stopPropagation(); };
  return <div ref={bar} className="conversation-search" role="search" aria-label={t('composer.searchLabel')}
    onKeyDown={event => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) { stop(event); onClose(); } }}>
    <div className="conversation-search-row">
      <Search size={14} aria-hidden="true" />
      <input ref={input} type="text" value={query} placeholder={t('composer.searchPlaceholder')} aria-label={t('composer.searchLabel')} spellCheck={false}
        onChange={event => { setQuery(event.target.value); if (!composing.current) setTerm(event.target.value); }}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={event => { composing.current = false; setTerm(event.currentTarget.value); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape') { stop(event); onClose(); }
          else if (event.key === 'Enter') { stop(event); step(event.shiftKey ? -1 : 1); }
        }} />
      <span className="conversation-search-count" aria-live="polite" data-none={none || undefined}>{count}</span>
      <button type="button" className="icon-button" aria-label={t('composer.searchPrevious')} {...tip(t('composer.searchPrevious'), t('composer.searchPreviousKeys'))}
        disabled={!total} onClick={() => step(-1)}><ChevronUp size={15} /></button>
      <button type="button" className="icon-button" aria-label={t('composer.searchNext')} {...tip(t('composer.searchNext'), t('composer.searchNextKeys'))}
        disabled={!total} onClick={() => step(1)}><ChevronDown size={15} /></button>
      <button type="button" className="icon-button" aria-label={t('composer.searchClose')} {...tip(t('composer.searchClose'), 'Esc')}
        onClick={onClose}><X size={15} /></button>
    </div>
    <div className="conversation-search-options">
      {/* Clicked, it leaves the focus in the box (typing goes on there); from the keyboard Space turns it
          on or off and Enter steps through the matches, as in the box. */}
      <label className="conversation-search-option" {...tip(t('composer.searchBodyOnlyHelp'))} onMouseDown={event => event.preventDefault()}>
        <input type="checkbox" checked={bodyOnly} onChange={event => setBodyOnly(event.target.checked)}
          onKeyDown={event => { if (event.key === 'Enter') { stop(event); step(event.shiftKey ? -1 : 1); } }} />
        <span>{t('composer.searchBodyOnly')}</span>
      </label>
      {hasOlder && <span className="conversation-search-older">
        <span>{t('composer.searchLoadedOnly')}</span>
        <button type="button" aria-disabled={loadingEarlier} onClick={() => { if (!loadingEarlier) loadEarlier(); }}>
          {t(loadingEarlier ? 'composer.loadingEarlier' : 'composer.loadEarlier')}
        </button>
      </span>}
    </div>
  </div>;
}
