import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { X } from 'lucide-react';
import { localeTag, setLocale, t } from '../../shared/i18n';
import {
  petKindLabels, petSizes, petTargetKey,
  type PetEvent, type PetLayout, type PetScreenPoint, type PetSessionItem, type PetTarget, type PetWindowAPI, type PetWindowState,
} from '../../shared/pet';
import { advanceAnimation, animationDrag, animationMood, animationPointerEnter, animationPointerLeave, animationReduced, animationWave, createAnimation, nextFrameMs } from './animation';
import { clearBubbles, createBubbles, receiveBubbles, reminderStatus, visibleBubbles } from './bubbles';
import { classifyPetClick, doubleClickWindowMs } from './clicks';

declare global {
  interface Window { pet: PetWindowAPI }
}

type PointerDrag = { id: number; start: PetScreenPoint; x: number; moved: boolean };
type PendingClick = { releasedAt: number; timer: ReturnType<typeof setTimeout> };
const screenPoint = (event: PointerEvent): PetScreenPoint => ({ screenX: event.screenX, screenY: event.screenY });
const locationText = (item: Pick<PetSessionItem, 'machine' | 'folder'>) => t('pet.location', { machine: item.machine, folder: item.folder });

function CloseButton({ label, close }: { label: 'pet.closePanel' | 'pet.closeBubble'; close(): void }) {
  return <button type="button" className="pet-close" aria-label={t(label)} onClick={close}>
    <X size={12} aria-hidden="true" />
  </button>;
}

function ConversationPanel({ items, showTitles, open, close }: {
  items: PetSessionItem[];
  showTitles: boolean;
  open(target: PetTarget): void;
  close(): void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const firstKey = items[0] && petTargetKey(items[0]);
  useLayoutEffect(() => {
    const container = panel.current;
    const capsule = container?.querySelector<HTMLElement>('.pet-capsule');
    if (!capsule || !container) return;
    // On the left edge the first capsule can be narrower than the list.
    const placeClose = () => container.style.setProperty('--pet-first-width', `${capsule.offsetWidth}px`);
    placeClose();
    const observer = new ResizeObserver(placeClose);
    observer.observe(capsule);
    return () => observer.disconnect();
  }, [firstKey]);

  return <div ref={panel} className="pet-panel" data-panel="">
    <div className="pet-panel-list" data-scrollable={items.length > 6 || undefined}>
      {items.length ? items.map(item => {
        const location = locationText(item);
        return <button className="pet-capsule" key={petTargetKey(item)} type="button"
          data-kind={item.kind} data-session={item.sessionId} title={location} onClick={() => { open(item); close(); }}>
          <span className="pet-dot" />
          <span className="pet-capsule-text">{showTitles ? item.title : location}</span>
          <span className="pet-status">{t(petKindLabels[item.kind])}</span>
        </button>;
      }) : <div className="pet-capsule"><span className="pet-capsule-text">{t('pet.noChats')}</span></div>}
    </div>
    <CloseButton label="pet.closePanel" close={close} />
  </div>;
}

function ReminderStack({ current, count, showTitles, open, close }: {
  current: PetEvent;
  count: number;
  showTitles: boolean;
  open(target: PetTarget): void;
  close(): void;
}) {
  return <div className="pet-reminders" data-layers={Math.min(count - 1, 2)}>
    {count > 2 && <div className="pet-capsule pet-reminder-edge" data-layer="2" aria-hidden="true" />}
    {count > 1 && <div className="pet-capsule pet-reminder-edge" data-layer="1" aria-hidden="true" />}
    <button className="pet-capsule pet-reminder" type="button" data-kind={current.kind} data-session={current.sessionId}
      key={current.id} title={locationText(current)} onClick={() => open(current)}>
      <span className="pet-dot" />
      <span className="pet-capsule-text">{showTitles ? current.title : locationText(current)}</span>
      <span className="pet-status">{t(reminderStatus[current.kind])}</span>
    </button>
    {count > 1 && <span className="pet-reminder-count" role="img" aria-label={t('pet.reminderCount', { count })}>{count}</span>}
    <CloseButton label="pet.closeBubble" close={close} />
  </div>;
}

export function PetApp() {
  const [state, setState] = useState<PetWindowState>();
  const animation = useRef(createAnimation());
  const [frame, setFrame] = useState({ row: 0, frame: 0 });
  const [bubbles, setBubbles] = useState(createBubbles);
  const [imageError, setImageError] = useState<string>();
  const [panelOpen, setPanelOpen] = useState(false);
  const pointer = useRef<PointerDrag | undefined>(undefined);
  const pendingClick = useRef<PendingClick | undefined>(undefined);
  const surface = useRef<HTMLDivElement>(null);
  const measure = useRef<() => void>(() => {});
  const [layout, setLayout] = useState<PetLayout>({ align: 'left', vertical: 'above' });
  const [surfacePlaced, setSurfacePlaced] = useState(false);

  const reminders = useMemo(() => state ? visibleBubbles(bubbles, state, panelOpen) : [], [state, bubbles, panelOpen]);
  const items = useMemo(() => state?.summary.items.filter(item => item.group === 'active' || item.group === 'open') ?? [], [state]);
  const current = reminders[0];
  const panelKind = panelOpen ? 'conversations' : current ? 'reminders' : undefined;
  const reschedule = useRef<() => void>(() => {});
  const drawFrame = () => {
    reschedule.current();
    const { row, frame } = animation.current;
    setFrame(current => current.row === row && current.frame === frame ? current : { row, frame });
  };

  useEffect(() => {
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let last = performance.now(), timer = 0, first = true;
    let scheduled = animation.current;
    const schedule = () => {
      window.clearTimeout(timer);
      scheduled = animation.current;
      if (document.hidden || motion.matches) return;
      timer = window.setTimeout(() => {
        const now = performance.now();
        animation.current = advanceAnimation(animation.current, now - last);
        last = now;
        schedule();
        drawFrame();
      }, nextFrameMs(scheduled));
    };
    const visibility = () => {
      last = performance.now();
      schedule();
    };
    reschedule.current = () => {
      // A new mood, wave or drag starts immediately. Repeated status updates or
      // pointer moves within the same frame must never postpone the next frame.
      const { row, frame } = animation.current;
      if (scheduled.row !== row || scheduled.frame !== frame) visibility();
    };
    const motionChanged = () => {
      animation.current = animationReduced(animation.current, motion.matches);
      drawFrame();
      visibility();
    };
    motionChanged();
    motion.addEventListener('change', motionChanged);
    document.addEventListener('visibilitychange', visibility);
    const unsubscribe = window.pet.onState(next => {
      setLocale(next.locale);
      document.documentElement.lang = localeTag(next.locale);
      document.title = t('pet.windowTitle');
      setState(next);
      setBubbles(previous => receiveBubbles(previous, next.summary.events, next.summary.items, next));
      animation.current = animationMood(animation.current, next.summary);
      if (first) {
        first = false;
        animation.current = animationWave(animation.current);
      }
      drawFrame();
    });
    void window.pet.ready().catch(() => {});
    return () => {
      unsubscribe();
      reschedule.current = () => {};
      window.clearTimeout(timer);
      clearTimeout(pendingClick.current?.timer);
      pendingClick.current = undefined;
      motion.removeEventListener('change', motionChanged);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);

  useEffect(() => {
    const url = state?.pet.url;
    if (!url) return;
    const image = new Image();
    image.onerror = () => setImageError(url);
    image.onload = () => setImageError(undefined);
    image.src = url;
    return () => { image.onload = image.onerror = null; };
  }, [state?.pet.url]);

  useLayoutEffect(() => {
    let request = 0, disposed = false;
    setSurfacePlaced(false);
    const resize = () => {
      const revision = ++request;
      const rect = surface.current?.getBoundingClientRect();
      void window.pet.layout({ width: rect?.width ?? 0, height: rect?.height ?? 0 }).then(result => {
        if (disposed || revision !== request) return;
        setLayout(previous => previous.align === result.align && previous.vertical === result.vertical ? previous : result);
        setSurfacePlaced(!!rect);
      }).catch(() => {});
    };
    measure.current = resize;
    resize();
    const observer = new ResizeObserver(resize);
    if (surface.current) observer.observe(surface.current);
    return () => { disposed = true; observer.disconnect(); };
  }, [panelKind]);

  useLayoutEffect(() => { if (panelKind) measure.current(); }, [state, panelKind]);

  function enterSprite(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'touch') return;
    animation.current = animationPointerEnter(animation.current);
    drawFrame();
  }

  function leaveSprite() {
    animation.current = animationPointerLeave(animation.current);
  }

  function open(target: PetTarget) {
    void window.pet.open({ workspaceId: target.workspaceId, sessionId: target.sessionId }).catch(() => {});
  }

  function singleClick() {
    animation.current = animationWave(animation.current);
    setPanelOpen(open => !open);
    drawFrame();
  }

  function clickSprite(releasedAt: number) {
    const pending = pendingClick.current;
    if (pending) {
      clearTimeout(pending.timer);
      pendingClick.current = undefined;
      if (classifyPetClick(releasedAt - pending.releasedAt) === 'double') {
        if (state?.mainFocused === false) void window.pet.showMain().catch(() => {});
        return;
      }
      // A second release can arrive before a delayed timer callback.
      singleClick();
    }
    const timer = setTimeout(() => {
      pendingClick.current = undefined;
      singleClick();
    }, doubleClickWindowMs);
    pendingClick.current = { releasedAt, timer };
  }

  function press(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || pointer.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = { id: event.pointerId, start: screenPoint(event), x: event.screenX, moved: false };
  }

  function drag(event: PointerEvent<HTMLDivElement>) {
    const active = pointer.current;
    if (!active || active.id !== event.pointerId) return;
    const point = screenPoint(event);
    if (!active.moved) {
      if (Math.hypot(point.screenX - active.start.screenX, point.screenY - active.start.screenY) <= 4) return;
      active.moved = true;
      animation.current = animationDrag(animation.current, 'start');
      void window.pet.dragStart(active.start).catch(() => {});
    }
    animation.current = animationDrag(animation.current, point.screenX - active.x);
    active.x = point.screenX;
    drawFrame();
    void window.pet.dragMove(point).then(() => { if (surface.current) measure.current(); }).catch(() => {});
  }

  function release(event: PointerEvent<HTMLDivElement>, click: boolean) {
    const active = pointer.current;
    if (!active || active.id !== event.pointerId) return;
    pointer.current = undefined;
    if (active.moved) {
      animation.current = animationDrag(animation.current, 'end');
      void window.pet.dragEnd().then(() => { if (surface.current) measure.current(); }).catch(() => {});
      drawFrame();
    } else if (click) clickSprite(event.timeStamp);
  }

  if (!state) return null;
  const size = petSizes[state.prefs.size];
  return <main className="pet-root" data-mood={state.summary.mood} data-align={layout.align} data-vertical={layout.vertical}>
    <div className="pet-sprite" data-row={frame.row} data-frame={frame.frame} data-size={state.prefs.size}
      data-image-error={imageError === state.pet.url || undefined}
      style={{
        ...size,
        backgroundImage: imageError === state.pet.url ? undefined : `url("${state.pet.url}")`,
        backgroundSize: `${8 * size.width}px auto`,
        backgroundPosition: `${-frame.frame * size.width}px ${-frame.row * size.height}px`,
      }}
      onPointerEnter={enterSprite} onPointerLeave={leaveSprite}
      onPointerDown={press} onPointerMove={drag} onPointerUp={event => release(event, true)}
      onPointerCancel={event => release(event, false)} onLostPointerCapture={event => release(event, false)}
      onContextMenu={event => { event.preventDefault(); void window.pet.contextMenu().catch(() => {}); }}
    />
    {panelKind && <div ref={surface} className="pet-surface" data-placed={surfacePlaced}>
      {panelOpen ? <ConversationPanel items={items} showTitles={state.prefs.showTitles} open={open} close={() => setPanelOpen(false)} />
        : current && <ReminderStack current={current} count={reminders.length} showTitles={state.prefs.showTitles}
          open={open} close={() => setBubbles(clearBubbles)} />}
    </div>}
  </main>;
}
