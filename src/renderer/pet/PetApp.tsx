import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { localeTag, setLocale, t } from '../../shared/i18n';
import {
  petKinds, petKindLabels, petSizes, petTargetKey,
  type PetLayout, type PetScreenPoint, type PetSessionItem, type PetTarget, type PetWindowAPI, type PetWindowState,
} from '../../shared/pet';
import { advanceAnimation, animationAction, animationDrag, animationMood, animationReduced, createAnimation } from './animation';
import { advanceBubbles, bubbleText, createBubbles, dismissBubble, hoverBubble, receiveBubbles } from './bubbles';

declare global {
  interface Window { pet: PetWindowAPI }
}

type PointerDrag = { id: number; start: PetScreenPoint; x: number; moved: boolean };
type HoverArea = 'sprite' | 'panel';
const screenPoint = (event: PointerEvent): PetScreenPoint => ({ screenX: event.screenX, screenY: event.screenY });

function HoverPanel({ items, offline, showTitles, open }: {
  items: PetSessionItem[];
  offline: number;
  showTitles: boolean;
  open(target: PetTarget): void;
}) {
  const visible = items.slice(0, 6);
  return <div className="pet-hover-panel" data-panel="">
    {petKinds.map(kind => {
      const group = visible.filter(item => item.kind === kind);
      return group.length > 0 && <section key={kind}>
        <h2>{t(kind === 'unread' ? 'pet.unreadReplies' : petKindLabels[kind])}</h2>
        {group.map(item => {
          const location = t('pet.location', { machine: item.machine, folder: item.folder });
          return <button className="pet-panel-row" key={petTargetKey(item)} type="button" data-kind={kind} onClick={() => open(item)}>
            <span className="pet-dot" />
            <span className="pet-panel-text">
              <span>{showTitles ? item.title : location}</span>
              {showTitles && <span className="pet-secondary">{location}</span>}
            </span>
          </button>;
        })}
      </section>;
    })}
    {items.length > visible.length && <p>{t('pet.moreChats', { count: items.length - visible.length })}</p>}
    {offline > 0 && <p>{t('pet.offlineMachines', { count: offline })}</p>}
  </div>;
}

export function PetApp() {
  const [state, setState] = useState<PetWindowState>();
  const animation = useRef(createAnimation());
  const [frame, setFrame] = useState({ row: 0, frame: 0 });
  const [bubbles, setBubbles] = useState(() => createBubbles(performance.now()));
  const bubblesRef = useRef(bubbles);
  const [imageError, setImageError] = useState<string>();
  const [hoverReady, setHoverReady] = useState(false);
  const hover = useRef({ sprite: false, panel: false });
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pointer = useRef<PointerDrag | undefined>(undefined);
  const surface = useRef<HTMLDivElement>(null);
  const measure = useRef<() => void>(() => {});
  const [layout, setLayout] = useState<PetLayout>({ align: 'left', vertical: 'above' });
  const [surfacePlaced, setSurfacePlaced] = useState(false);

  const current = bubbles.current?.event;
  const panelKind = current ? 'bubble' : hoverReady && state && (state.summary.items.length || state.summary.offlineMachines) ? 'hover' : undefined;
  const changeBubbles = (next: typeof bubbles) => {
    bubblesRef.current = next;
    setBubbles(next);
  };
  const drawFrame = () => {
    const { row, frame } = animation.current;
    setFrame(current => current.row === row && current.frame === frame ? current : { row, frame });
  };

  useEffect(() => {
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let last = performance.now(), request = 0, first = true;
    const tick = (now: number) => {
      const previous = animation.current;
      animation.current = advanceAnimation(previous, now - last);
      last = now;
      if (animation.current.row !== previous.row || animation.current.frame !== previous.frame) drawFrame();
      request = requestAnimationFrame(tick);
    };
    const visibility = () => {
      cancelAnimationFrame(request);
      if (!document.hidden && !motion.matches) {
        last = performance.now();
        request = requestAnimationFrame(tick);
      }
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
      const { state: notifications, fresh } = receiveBubbles(
        bubblesRef.current, next.summary.events, next.summary.items, next, performance.now(),
      );
      changeBubbles(notifications);
      animation.current = animationMood(animation.current, next.summary.mood);
      if (first) {
        first = false;
        animation.current = animationAction(animation.current, 'wave');
      }
      for (const event of fresh) if (event.kind === 'done') animation.current = animationAction(animation.current, 'done');
      drawFrame();
    });
    void window.pet.ready().catch(() => {});
    return () => {
      unsubscribe();
      cancelAnimationFrame(request);
      clearTimeout(hoverTimer.current);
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

  useEffect(() => {
    if (!bubbles.current || bubbles.hovered) return;
    const wait = Math.max(0, bubbles.current.remaining - (performance.now() - bubbles.at));
    const timer = setTimeout(() => changeBubbles(advanceBubbles(bubblesRef.current, performance.now())), wait);
    return () => clearTimeout(timer);
  }, [bubbles]);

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
  useEffect(() => {
    if (panelKind !== 'hover' && hover.current.panel) leaveHover('panel');
  }, [panelKind]);

  function enterHover(area: HoverArea) {
    hover.current[area] = true;
    clearTimeout(hoverTimer.current);
    if (area === 'sprite' && !hoverReady) hoverTimer.current = setTimeout(() => setHoverReady(true), 600);
  }

  function leaveHover(area: HoverArea) {
    hover.current[area] = false;
    if (hover.current.sprite || hover.current.panel) return;
    clearTimeout(hoverTimer.current);
    hoverTimer.current = setTimeout(() => setHoverReady(false), 300);
  }

  function open(target: PetTarget) {
    void window.pet.open({ workspaceId: target.workspaceId, sessionId: target.sessionId }).catch(() => {});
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
    } else if (click) {
      animation.current = animationAction(animation.current, 'wave');
      const target = state?.summary.items.find(item => item.kind === 'waiting') ?? current;
      if (target) open(target);
      else void window.pet.showMain().catch(() => {});
    }
    drawFrame();
  }

  if (!state) return null;
  const size = petSizes[state.prefs.size];
  const text = current && bubbleText(current, state.prefs.showTitles);
  const dismiss = () => changeBubbles(dismissBubble(bubblesRef.current, performance.now()));
  return <main className="pet-root" data-mood={state.summary.mood} data-align={layout.align} data-vertical={layout.vertical}>
    <div className="pet-sprite" data-row={frame.row} data-frame={frame.frame} data-size={state.prefs.size}
      data-image-error={imageError === state.pet.url || undefined}
      style={{
        ...size,
        backgroundImage: imageError === state.pet.url ? undefined : `url("${state.pet.url}")`,
        backgroundSize: `${8 * size.width}px auto`,
        backgroundPosition: `${-frame.frame * size.width}px ${-frame.row * size.height}px`,
      }}
      onPointerEnter={() => enterHover('sprite')} onPointerLeave={() => leaveHover('sprite')}
      onPointerDown={press} onPointerMove={drag} onPointerUp={event => release(event, true)}
      onPointerCancel={event => release(event, false)} onLostPointerCapture={event => release(event, false)}
      onContextMenu={event => { event.preventDefault(); void window.pet.contextMenu().catch(() => {}); }}
    />
    {panelKind && <div ref={surface} className="pet-surface" data-placed={surfacePlaced}
      onPointerEnter={() => panelKind === 'hover' && enterHover('panel')}
      onPointerLeave={() => panelKind === 'hover' && leaveHover('panel')}>
      {current && text ? <div className="pet-bubble" data-kind={current.kind} data-session={current.sessionId} key={current.id}
        onClick={() => { open(current); dismiss(); }}
        onPointerEnter={() => changeBubbles(hoverBubble(bubblesRef.current, true, performance.now()))}
        onPointerLeave={() => changeBubbles(hoverBubble(bubblesRef.current, false, performance.now()))}>
        <button type="button" className="pet-bubble-open">
          <span>{text.title}</span>
          {text.location && <span className="pet-secondary">{text.location}</span>}
        </button>
        <button type="button" className="pet-bubble-close" aria-label={t('pet.closeBubble')}
          onClick={event => { event.stopPropagation(); dismiss(); }}>×</button>
      </div> : <HoverPanel items={state.summary.items} offline={state.summary.offlineMachines} showTitles={state.prefs.showTitles}
        open={target => { open(target); setHoverReady(false); }} />}
    </div>}
  </main>;
}
