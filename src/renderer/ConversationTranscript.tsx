import { Component, createRef, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Laptop, Server } from "lucide-react";
import type { ChatMessage, MessageAttachment, SessionSnapshot, TurnScan, Workspace } from "../shared/types";
import { TurnRail } from "./TurnRail";
import { GROUP_SIZE, groupOrigin, messageEdge, ParkedTranscript } from "./transcript-groups";
import type { RailTurn } from "./turn-rail";
import type { ArtifactTarget } from "./ArtifactDrawer";
import type { LineRange } from "./artifact-paths";
import { ArtifactReferenceScope } from "./ArtifactReferenceScope";
import { MessageDisplay } from "./MessageDisplay";
import { RewindEnabledContext, RewindHandlerRefContext } from "./rewind-scope";
import { shouldTranscriptUpdate } from "./transcript-update";
import { ConversationSearch } from "./ConversationSearch";
import { ConversationTaskList } from './ConversationTaskList';
import { ScrollHold } from './scroll-hold';
import type { TaskPlacement } from './turn-tasks';
import type { ReplyDetail } from "./desktop-state";
import { DOCK_ITEMS, FADE_LEAVE_MS, FadeController, dockFades, prefersReducedMotion, transcriptFades, type PinnedBox } from "./content-fade";
import { anchorIndex, keepReading, readingAnchor, takeReading, type ReadingPosition } from "./reading-position";
import { reportDiagnostic } from "./diagnostics";
import { ConversationClock } from "./conversation-zone";
import "./content-fade.css";
import { onLocaleChange, t } from '../shared/i18n';

interface Props {
  workspace?: Workspace;
  sessionId?: string;
  /** The conversation the pane selected for this transcript: where the reader is when it goes is kept for its tab,
   * and with `resume` (the pane came from another conversation, not a reload of this one) it shows there again
   * once its messages are in (reading-position.ts). */
  chat?: { workspaceId: string; sessionId: string };
  resume?: boolean;
  replyDetail: ReplyDetail;
  showThinkingAsText: boolean;
  working?: boolean;
  sleeping?: boolean;
  sleepDurationMs?: number;
  messages?: ChatMessage[];
  tasks?: SessionSnapshot['tasks'];
  /** A finished turn's task list, at the end of that turn (turn-tasks.ts). */
  turnTasks?: TaskPlacement['after'];
  historyPage?: SessionSnapshot["historyPage"];
  loadEarlier: (cursor: string) => Promise<void>;
  /** The turns older than the loaded messages, for the turn rail (TurnRail.tsx), and reading older pages
   * until one of them is loaded. */
  turnIndex?: () => Promise<TurnScan>;
  loadThroughTurn?: (uuid: string) => Promise<void>;
  onFollowLatest: (following: boolean) => void;
  onRewind?: (uuid: string) => void;
  /** Right-click t('composer.quote'): quote text into the composer. */
  onQuote?: (text: string) => void;
  openArtifact: (target: ArtifactTarget) => void;
  /** Floats over the conversation's top right corner (the activity card). */
  overlay?: ReactNode;
  /** The input area floating over the bottom of the conversation: the messages
   * scroll under it (the scrollbar runs to the bottom) and end above it. */
  dock?: HTMLElement | null;
  /** Changes when the input area gets what opening the conversation brings (a saved chat's resume bar once the
   * first read and the folder list are in, late on a slow machine): what comes with it shows as it is. */
  dockQuiet?: string;
  /** Changes whenever cards/bars in the dock enter or leave so `shouldComponentUpdate` can skip pure composer typing
   * renders without missing dock fade/measure cycles. */
  dockKey?: string;
  children: ReactNode;
}

interface State {
  readingEarlier: boolean;
  loading: boolean;
  error?: { cursor: string; message: string };
  /** The search bar (Ctrl+F, ⌘F on macOS): `request` counts the presses, each focusing it again. */
  search?: { request: number; seed?: string };
  /** The turn rail: the older turns, the one being read up to (its key) and one that could not be. */
  older: TurnScan;
  turnLoading?: string;
  turnFailed?: { key: string; message: string };
}

interface ScrollAnchor {
  message: Element;
  offset: number;
  /** With an Antigravity reply in view (`data-process-folds`): what is in view, top down (processAnchor). */
  shown?: ShownBlock[];
  /** The same as a reading position, to find it again when an update drops its page (reading-position.ts). */
  position?: ReadingPosition;
  /** Pending viewport resize shift if a poll snapshot landed between a window/pane resize and ResizeObserver
   * (so componentDidUpdate's recordBottom does not swallow it; dock-only changes during commit stay unshifted). */
  preResizeShift?: number;
}
/** A message in view, or a block of an Antigravity reply in view (with the reply and where in it the block is), and its
 * offset from the view's top. */
interface ShownBlock { element: Element; offset: number; message?: Element; within?: number }

/** A line near the bottom edge of the visible conversation, and its distance above that edge. */
interface BottomAnchor { element: Element; offset: number; viewTop: number; viewBottom: number; viewWidth: number; viewHeight: number }

function replyLayoutChanged(previous: Props, current: Props) {
  return previous.replyDetail !== current.replyDetail || previous.showThinkingAsText !== current.showThinkingAsText;
}

/** What bringing a reader's place back did (diagnostics: renderer.render "reading position: …", no content). */
const readingStep = (step: string, data: Record<string, string | number | boolean | undefined>) =>
  reportDiagnostic({ kind: "render", message: `reading position: ${step}`, data });

/** No turns before the loaded ones (none read, or none to read). */
const NO_SCAN: TurnScan = { entries: [] };
/** Messages that already faded in once (a new chat's first message shows again when the chat opens). */
const introduced = new Set<string>();
const introduce = (id: string) => {
  introduced.add(id);
  if (introduced.size > 64) introduced.delete(introduced.values().next().value!);
};

// Capture the visible message immediately before React changes the DOM. A
// reader can keep scrolling while an IPC request (or another pane's request)
// is in flight, so its offset at request time would be stale.
export class ConversationTranscript extends Component<Props, State, ScrollAnchor | null> {
  state: State = { readingEarlier: false, loading: false, older: NO_SCAN };
  /** The latest turn index request, and the turn to bring into view once its page is in. */
  private turnRequest = 0;
  private revealUuid?: string;
  private area = createRef<HTMLDivElement>();
  private viewport = createRef<HTMLDivElement>();
  private followLatest = true;
  private lastScrollTop = 0;
  private loading = false;
  private mounted = false;
  private resize?: ResizeObserver;
  private readonly parked = new ParkedTranscript();
  private origin?: ReturnType<typeof groupOrigin>;
  private observedContent?: Element | null;
  private observedDock?: HTMLElement | null;
  private bottomAnchor?: BottomAnchor;
  private bottomAnchorFrame?: number;
  // Only the reader's own scrolling (wheel, touch, keys, scrollbar) leaves the
  // latest message; zoom, window and input box changes never do.
  private intentAt = -Infinity;
  private pointerHeld = false;
  private pointerAt = -Infinity;
  // New content fades in, removed content fades out (content-fade.ts): the conversation, and the
  // input area's cards and bars. Before each change, where those cards were and how tall the area was.
  private fade?: FadeController;
  private dockFade?: FadeController;
  private dockBoxes = new Map<Element, PinnedBox>();
  private dockHeight?: number;
  private dockEase?: number;
  private fadingUntil = -Infinity;
  private noteFading = () => { this.fadingUntil = performance.now() + FADE_LEAVE_MS + 100; };
  /** Where the focus was before the search bar took it: it goes back there when the bar closes. */
  private searchReturn?: HTMLElement;
  /** The first messages came in: the place the reader left this conversation was looked up (`resumeReading`). */
  private resumeChecked = false;
  /** That place, until it is in view: its page may have to be read again first (`restoreReading`). */
  private restore?: ReadingPosition;
  private restoreRead?: ReadingPosition;
  private restoreRounds = 0;
  /** Reads that came back with the page cursor where it was though older pages remain (restoreReading). */
  private restoreStalls = 0;
  /** The message at the top where the reader's own scrolling (or a restore) left it: what a tab keeps when it goes.
   * Later resizes keep the line at the bottom edge instead (keepPosition), which moves the top: the place stays.
   * `edge`: where the view's top edge was when last seen (client px). A notice above the view that comes, goes or
   * wraps (a narrower pane) moves only that edge, not what is shown: the place moves with it (keepPosition). */
  private readPlace?: { message: Element; offset: number; edge: number };

  private unsubscribeLocale?: () => void;

  componentDidMount() {
    this.mounted = true;
    // A kept transcript can keep the same props across a language change.
    this.unsubscribeLocale = onLocaleChange(() => this.forceUpdate());
    // The pane reloads this conversation (retry, a reconnected machine, a saved folder): from its latest message.
    if (!this.props.resume && this.props.chat) takeReading(this.props.chat);
    this.parked.check(this.viewport.current);
    this.scrollToLatest();
    this.props.onFollowLatest(true);
    const viewport = this.viewport.current;
    if (viewport) {
      // The viewport (window, zoom, input box, panels) or its content (images,
      // expanded blocks) changed size: keep the latest message, or the line
      // being read at the bottom edge, where it was. The border box: the
      // padding kept under the input area is not a resize.
      this.resize = new ResizeObserver(entries => {
        const viewChanged = entries.some(entry => entry.target === viewport || entry.target === this.observedDock);
        this.parked.check(viewport);
        if (viewChanged) {
          this.fitDock();
          this.parked.show(viewport);
        }
        this.keepPosition(viewChanged);
      });
      this.resize.observe(viewport, { box: "border-box" });
      if (this.area.current) this.fade = new FadeController(this.area.current, transcriptFades, { subtree: true, text: true, onLeave: this.noteFading });
      this.observeContent();
      this.observeDock();
      if (this.followLatest) {
        viewport.scrollTop = viewport.scrollHeight;
        this.lastScrollTop = viewport.scrollTop;
      }
    }
    window.addEventListener("pointerup", this.releasePointer);
    window.addEventListener("pointercancel", this.releasePointer);
    this.readTurnIndex();
    this.resumeReading();
    this.parked.show(viewport);
    this.parked.stream(viewport, !!this.props.working, this.props.messages?.length ?? 0);
  }

  componentWillUnmount() {
    this.unsubscribeLocale?.();
    this.mounted = false;
    // The pane shows something else: where the reader is now (the messages are still laid out here) is kept for
    // its tab, or the place still to be restored. Nothing shown yet: what was kept stays.
    if (this.props.chat && this.resumeChecked) keepReading(this.props.chat, this.restore ?? this.readingPosition());
    // A kept transcript (TranscriptSlots.tsx) mounts again when its tab shows: it looks the place up again then.
    this.resumeChecked = false;
    this.restore = this.restoreRead = undefined;
    this.restoreRounds = this.restoreStalls = 0;
    this.readPlace = undefined;
    this.cancelRecordBottom();
    this.bottomAnchor = undefined;
    // A turn of the rail still being read when the reader left is not brought into view later.
    this.revealUuid = undefined;
    this.resize?.disconnect();
    this.fade?.dispose();
    this.parked.park(this.viewport.current);
    this.endDockFade();
    this.observedContent = this.observedDock = undefined;
    window.removeEventListener("pointerup", this.releasePointer);
    window.removeEventListener("pointercancel", this.releasePointer);
  }

  private releasePointer = () => { this.pointerHeld = false; };
  private noteIntent = () => { this.intentAt = performance.now(); };
  // A press on the scrollbar may end without a pointerup reaching the page.
  private get userScrolling() {
    const now = performance.now();
    return (this.pointerHeld && now - this.pointerAt < 30_000) || now - this.intentAt < 700;
  }

  private observeContent() {
    const content = this.viewport.current?.firstElementChild;
    if (content === this.observedContent) return;
    if (this.observedContent) this.resize?.unobserve(this.observedContent);
    this.observedContent = content;
    if (content) this.resize?.observe(content);
    // The conversation shows (first open, another chat, the cache again): it and what the read
    // catches up with right after appear as they are. A new chat (only the message just sent, no
    // history to catch up with) is news: its first message fades in once, and its reply after it.
    if (!content?.classList.contains("conversation")) return;
    const sending = this.props.messages?.length && this.props.messages.every(message => message.source === "pending") ? this.props.messages : [];
    // The cards above the input box too: the "resume" bar of a saved one can come with the first read, late on a slow machine.
    if (!sending.length) { this.fade?.settle(); this.dockFade?.settle(); }
    this.fade?.enter(sending.filter(message => !introduced.has(message.id))
      .flatMap(message => [...content.querySelectorAll(`.message[data-message-id="${CSS.escape(message.id)}"]`)]));
    for (const message of sending) introduce(message.id);
  }

  private observeDock() {
    const dock = this.props.dock ?? null;
    if (dock === this.observedDock || !this.resize) return;
    if (this.observedDock) this.resize.unobserve(this.observedDock);
    this.endDockFade();
    this.observedDock = dock;
    if (dock) {
      this.resize.observe(dock, { box: "border-box" });
      this.dockFade = new FadeController(dock, dockFades, { subtree: false, pinned: element => this.dockBoxes.get(element), onLeave: this.easeDock });
      this.dockFade.settle();
    }
    this.fitDock();
  }

  /** Room under the last message for the input area (and the jump button above it). */
  private fitDock(): boolean {
    const area = this.area.current, viewport = this.viewport.current;
    if (!area || !viewport) return false;
    const box = viewport.getBoundingClientRect();
    const inset = `${Math.max(0, box.bottom - this.visibleBottom(box))}px`;
    if (area.style.getPropertyValue("--dock-inset") === inset) return false;
    area.style.setProperty("--dock-inset", inset);
    return true;
  }

  /** The bottom edge of the visible conversation: the top of the input area floating over it. */
  private visibleBottom(box: DOMRect) {
    const dock = this.observedDock;
    return dock?.isConnected ? Math.max(box.top, Math.min(box.bottom, dock.getBoundingClientRect().top)) : box.bottom;
  }

  /** Before a change: where the input area's cards and bars are (a leaving one stays there while it fades). */
  private measureDock() {
    this.dockBoxes.clear();
    this.dockHeight = undefined;
    const dock = this.observedDock;
    if (!dock?.isConnected || !this.dockFade || prefersReducedMotion()) return;
    let box: DOMRect | undefined;
    for (const child of dock.children) {
      if (child.hasAttribute("data-leaving") || !child.matches(DOCK_ITEMS)) continue;
      box ??= dock.getBoundingClientRect();
      const rect = child.getBoundingClientRect();
      this.dockBoxes.set(child, { left: rect.left - box.left, bottom: box.bottom - rect.bottom, width: rect.width, height: rect.height });
    }
    this.dockHeight = box?.height;
  }

  /** A card or bar left the input area: while following the latest message, the area eases to its
   * new height (the conversation above follows through the ResizeObserver) instead of dropping at
   * once. Reading older messages, it drops at once as before: the line being read moves with the
   * area's top either way, and a moving area would race the anchor's corrections. */
  private easeDock = () => {
    const dock = this.observedDock, from = this.dockHeight;
    if (!dock || from === undefined || !this.followLatest) return;
    window.clearTimeout(this.dockEase);
    dock.style.transition = "none";
    dock.style.minHeight = "";
    const to = dock.getBoundingClientRect().height;
    if (from - to < 1) { dock.style.transition = ""; return; }
    this.noteFading();
    dock.style.minHeight = `${from}px`;
    void dock.offsetHeight;
    dock.style.transition = `min-height ${FADE_LEAVE_MS}ms ease`;
    dock.style.minHeight = `${to}px`;
    this.dockEase = window.setTimeout(() => { dock.style.minHeight = dock.style.transition = ""; }, FADE_LEAVE_MS + 40);
  };

  private endDockFade() {
    this.dockFade?.dispose();
    this.dockFade = undefined;
    window.clearTimeout(this.dockEase);
    if (this.observedDock) this.observedDock.style.minHeight = this.observedDock.style.transition = "";
  }

  /** A wheel over the input area scrolls the conversation, unless what is under
   * the pointer scrolls by itself (a long draft, a question, the terminal). */
  wheelFromDock = (event: WheelEvent) => {
    const viewport = this.viewport.current, dock = this.observedDock;
    if (!viewport || !dock || event.ctrlKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    for (let element = event.target instanceof Element ? event.target : null; element && element !== dock; element = element.parentElement) {
      const style = getComputedStyle(element);
      // A dialog over the window (the rewind picker), or a box with its own scrolling.
      if (style.position === "fixed" || (/auto|scroll/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 1)) return;
    }
    this.noteIntent();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? viewport.clientHeight : 1;
    viewport.scrollTop += event.deltaY * unit;
    if (event.deltaY < 0 && viewport.scrollTop <= 0) void this.loadEarlier();
  };

  private keepPosition(viewportResized: boolean) {
    const viewport = this.viewport.current;
    if (!viewport) return;
    if (this.restore) return;
    // A fold the reader just opened or closed: its row stays put, its content unfolds below it (this resize only).
    const held = this.held;
    this.held = undefined;
    if (held && !viewportResized && held.element.isConnected && performance.now() - held.at < 1000) {
      viewport.scrollTop += held.element.getBoundingClientRect().top - held.top;
      this.onScroll();
      return;
    }
    // The reader opened a block (a click or key just now): it unfolds downwards
    // where it is, and the latest message may leave the view.
    if (this.followLatest && !viewportResized && this.userScrolling) {
      this.onScroll();
      return;
    }
    let shifted = false;
    const anchorAlive = !!this.bottomAnchor?.element.isConnected;
    if (this.followLatest) {
      viewport.scrollTop = viewport.scrollHeight;
      shifted = true;
    } else if (anchorAlive) {
      const box = viewport.getBoundingClientRect(), now = this.bottomAnchor!.element.getBoundingClientRect().top - this.visibleBottom(box);
      const delta = now - this.bottomAnchor!.offset;
      if (Math.abs(delta) >= 0.5) {
        viewport.scrollTop += delta;
        shifted = true;
      }
      // The view's top edge moved (a notice above it came, went or wrapped) and this kept what is shown where it was:
      // the place keeps its spot on the screen too, so the tab comes back as it was left.
      if (viewportResized && this.readPlace) this.readPlace.offset -= box.top - this.readPlace.edge;
    }
    if (this.readPlace) this.readPlace.edge = viewport.getBoundingClientRect().top;
    this.lastScrollTop = viewport.scrollTop;
    if (this.followLatest || viewportResized || shifted || !anchorAlive) this.recordBottom();
  }

  private cancelRecordBottom() {
    if (this.bottomAnchorFrame !== undefined) {
      cancelAnimationFrame(this.bottomAnchorFrame);
      this.bottomAnchorFrame = undefined;
    }
  }

  /** Coalesce bottom-edge hit-testing to once per animation frame during scroll or non-shifting updates. */
  private scheduleRecordBottom() {
    if (this.followLatest) { this.cancelRecordBottom(); this.bottomAnchor = undefined; return; }
    if (this.bottomAnchorFrame !== undefined) return;
    this.bottomAnchorFrame = requestAnimationFrame(() => {
      this.bottomAnchorFrame = undefined;
      if (this.mounted && !this.followLatest) this.recordBottom();
    });
  }

  /** Remember the block at the bottom edge while reading older messages. */
  private recordBottom() {
    this.cancelRecordBottom();
    const viewport = this.viewport.current;
    if (!viewport || this.followLatest) { this.bottomAnchor = undefined; return; }
    const box = viewport.getBoundingClientRect();
    const bottom = this.visibleBottom(box);
    if (bottom <= box.top) return;
    let element = document.elementFromPoint(box.left + box.width / 2, bottom - 6);
    if (!element || element === viewport || element === this.observedContent || !viewport.contains(element)) {
      const messages = viewport.getElementsByClassName("message");
      let low = 0, high = messages.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (messages[mid].getBoundingClientRect().top < bottom) low = mid + 1;
        else high = mid;
      }
      element = messages[low - 1] ?? null;
    }
    while (element && element.parentElement && element.parentElement !== viewport && getComputedStyle(element).display.startsWith("inline"))
      element = element.parentElement;
    this.bottomAnchor = element
      ? { element, offset: element.getBoundingClientRect().top - bottom, viewTop: box.top, viewBottom: bottom, viewWidth: box.width, viewHeight: box.height }
      : undefined;
  }

  getSnapshotBeforeUpdate(previous: Props, previousState: State): ScrollAnchor | null {
    // Kept out of sight (TranscriptSlots.tsx): nothing is laid out, and it mounts again before it shows.
    if (!this.mounted) return null;
    this.measureDock();
    if (this.followLatest ||
      (previous.messages === this.props.messages && !replyLayoutChanged(previous, this.props) && previousState.error === this.state.error)) return null;
    const anchor = this.topAnchor(), id = anchor?.message.getAttribute("data-message-id");
    if (!anchor) return null;
    const viewport = this.viewport.current!;
    const box = viewport.getBoundingClientRect(), bottom = this.visibleBottom(box), ba = this.bottomAnchor;
    const viewportResized = !!ba?.element.isConnected && ba.viewWidth > 0 && ba.viewHeight > 0
      && (Math.abs(box.width - ba.viewWidth) > 0.5 || Math.abs(box.height - ba.viewHeight) > 0.5
        || Math.abs(box.top - ba.viewTop) > 0.5 || Math.abs(bottom - ba.viewBottom) > 0.5);
    const preResizeShift = viewportResized ? (ba.element.getBoundingClientRect().top - bottom) - ba.offset : undefined;
    return id ? { ...anchor, preResizeShift, position: readingAnchor(previous.messages ?? [], id, anchor.offset) } : { ...anchor, preResizeShift };
  }

  /** The first message in view (or below the top edge) and how far its top is below that edge.
   * `includeShown`: collect visible blocks inside `data-process-folds` replies (only needed before DOM updates). */
  private topAnchor(includeShown = true): ScrollAnchor | null {
    const viewport = this.viewport.current;
    if (!viewport) return null;
    const messages = viewport.getElementsByClassName("message");
    const viewBox = viewport.getBoundingClientRect();
    const top = viewBox.top;
    let first = 0;
    let end = messages.length;
    while (first < end) {
      const middle = (first + end) >> 1;
      if (messageEdge(messages[middle], "bottom", top) <= top) first = middle + 1;
      else end = middle;
    }
    const message = messages[first];
    if (!message) return null;
    const offset = message.getBoundingClientRect().top - top;
    if (!includeShown || !viewport.querySelector(".message[data-process-folds]")) return { message, offset };
    // Antigravity/Codex replies fold their work (ProcessFold) when an answer comes: with one in view, what is in view block by block.
    const bottom = this.visibleBottom(viewBox), shown: ShownBlock[] = [];
    for (let i = first; i < messages.length; i++) {
      const box = messages[i].getBoundingClientRect();
      if (box.top >= bottom) break;
      if (!messages[i].hasAttribute("data-process-folds")) { shown.push({ element: messages[i], offset: box.top - top }); continue; }
      const children = messages[i].querySelector(":scope > .message-content")?.children;
      if (!children?.length) continue;
      let cFirst = 0, cEnd = children.length;
      while (cFirst < cEnd) {
        const mid = (cFirst + cEnd) >> 1;
        if (children[mid].getBoundingClientRect().bottom <= top) cFirst = mid + 1;
        else cEnd = mid;
      }
      while (cFirst > 0 && children[cFirst - 1].getBoundingClientRect().bottom > top) cFirst--;
      for (let j = cFirst; j < children.length; j++) {
        const child = children[j], block = child.getBoundingClientRect();
        if (block.top >= bottom) break;
        if (block.bottom > top) shown.push({ element: child, offset: block.top - top, message: messages[i], within: block.top - box.top });
      }
    }
    return { message, offset, ...(shown.some(block => block.message) && { shown }) };
  }

  /** Where to keep the view when Antigravity replies in it folded their work (ProcessFold): what was in view and is
   * still there stays where it was, the first block after what folded (the answer read as it streamed) before any other,
   * else the first one in view; all of the view folded away, its fold's row comes to the top. None without an Antigravity
   * reply in view (the top message keeps its place, as always). */
  private processAnchor({ shown }: ScrollAnchor): { element: Element; offset: number } | undefined {
    if (!shown) return;
    const alive = (block: ShownBlock) => block.element.isConnected && block.element.getClientRects().length > 0;
    const gone = shown.findIndex(block => !alive(block));
    if (gone < 0) return shown[0];
    let last = shown.length - 1;
    while (alive(shown[last])) last--;
    const kept = shown.slice(last + 1).find(alive) ?? shown.slice(0, gone).find(alive);
    if (kept) return kept;
    const { message, within = 0, offset } = shown[gone], folds = message?.querySelectorAll(":scope > .message-content > .process-fold");
    if (!message?.isConnected || !folds?.length) return;
    const top = message.getBoundingClientRect().top;
    const fold = [...folds].filter(item => item.getBoundingClientRect().top - top <= within + 1).at(-1) ?? folds[0];
    return { element: fold, offset: Math.max(0, offset) };
  }

  /** A fold the reader toggles (scroll-hold.ts): where its row was, kept through the resize that follows. */
  private held?: { element: Element; top: number; at: number };
  holdPlace = (element: Element) => { this.held = { element, top: element.getBoundingClientRect().top, at: performance.now() }; };

  /** Public live reading position snapshot for cross-window tab transfer. */
  currentReadingPosition(): ReadingPosition | undefined {
    return this.restore ?? this.readingPosition();
  }

  /** Where the reader is: none at the latest message. */
  private readingPosition(): ReadingPosition | undefined {
    const anchor = this.followLatest ? null : this.readPlace?.message.isConnected ? this.readPlace : this.topAnchor(false);
    const id = anchor?.message.getAttribute("data-message-id");
    return id ? readingAnchor(this.props.messages ?? [], id, anchor!.offset) : undefined;
  }

  /** The conversation's first messages are in: back where the reader left it, when it was not at the latest one. */
  private resumeReading() {
    const chat = this.props.chat;
    if (this.resumeChecked || !chat || !this.props.messages?.length) return;
    this.resumeChecked = true;
    const position = this.props.resume ? takeReading(chat) : undefined;
    if (!position) return;
    readingStep("resume", { messages: this.props.messages.length, turn: !!position.turn, after: position.after });
    this.restore = position;
    this.restoreRounds = this.restoreStalls = 0;
    if (this.followLatest) this.props.onFollowLatest(false);
    this.followLatest = false;
    this.setState({ readingEarlier: true });
    this.restoreReading();
  }

  /** The kept place in view once its message is in, reading older pages up to its turn when they were dropped
   * meanwhile (a fresh read: the reader left the cache, the folder was saved). Gone (rewound): the latest message. */
  private restoreReading() {
    const position = this.restore, viewport = this.viewport.current, messages = this.props.messages;
    if (!position || !viewport || !messages?.length) return;
    const at = anchorIndex(messages, position);
    const element = at >= 0 ? viewport.querySelector(`.message[data-message-id="${CSS.escape(messages[at].id)}"]`) : null;
    if (element) {
      readingStep("restored", { index: at, messages: messages.length });
      this.restore = undefined;
      if (this.followLatest) this.props.onFollowLatest(false);
      this.followLatest = false;
      this.readPlace = { message: element, offset: position.offset, edge: viewport.getBoundingClientRect().top };
      viewport.scrollTop += element.getBoundingClientRect().top - viewport.getBoundingClientRect().top - position.offset;
      this.lastScrollTop = viewport.scrollTop;
      const readingEarlier = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight > 2;
      if (this.state.readingEarlier !== readingEarlier) this.setState({ readingEarlier });
      this.recordBottom();
      return;
    }
    const page = this.props.historyPage, load = this.props.loadThroughTurn;
    if (this.restoreRead === position) return;
    // First its turn's pages at once (loadThroughTurn); when that brought nothing (the reader already holds the
    // turn but does not show it yet), older pages one by one, while each brings some.
    const read = this.restoreRounds === 0 && load ? () => load(position.turn!) : () => this.props.loadEarlier(page!.cursor);
    if (at >= 0 || !position.turn || !page?.hasOlder || this.restoreRounds >= 16) {
      readingStep("gave up", { index: at, turn: !!position.turn, older: !!page?.hasOlder, rounds: this.restoreRounds, messages: messages.length });
      this.scrollToLatest();
      return;
    }
    readingStep("reading older pages", { messages: messages.length, round: this.restoreRounds });
    // Meanwhile the oldest loaded message, the nearest one, shows; the pages come in above it.
    this.restoreRead = position;
    this.restoreRounds++;
    this.loading = true;
    this.setState({ loading: true, error: undefined });
    viewport.scrollTop = 0;
    this.lastScrollTop = 0;
    this.recordBottom();
    const cursor = page.cursor;
    Promise.resolve().then(read).catch(error => readingStep("read failed", { error: String(error).slice(0, 200) })).finally(() => {
      this.loading = false;
      // State always (a kept transcript out of sight shows it when it is back), the view only while it shows.
      this.setState({ loading: false });
      if (!this.mounted || this.restore !== position) return;
      this.restoreRead = undefined;
      // The cursor where it was though older pages remain: the page may still come, in a snapshot the main process
      // pushes a moment later (App drops this request's own answer when another snapshot came meanwhile, as during
      // the fresh read that dropped the pages: macOS CI gave up 27 ms after asking). Asked again, a few times.
      if (this.props.historyPage?.cursor === cursor && this.restoreRounds > 1 && this.props.historyPage?.hasOlder && this.restoreStalls < 5) {
        this.restoreStalls++;
        readingStep("page not in yet", { stalls: this.restoreStalls, messages: this.props.messages?.length ?? 0 });
        setTimeout(() => { if (this.mounted && this.restore === position) this.restoreReading(); }, 200 * this.restoreStalls);
        return;
      }
      // Nothing more came (or it failed), and not given up by the reader's own scrolling: the latest message.
      if (this.props.historyPage?.cursor === cursor && this.restoreRounds > 1) {
        readingStep("not found after reading", { messages: this.props.messages?.length ?? 0, older: !!this.props.historyPage?.hasOlder });
        this.scrollToLatest();
        return;
      }
      this.restoreReading();
    });
  }

  componentDidUpdate(previous: Props, previousState: State, anchor?: ScrollAnchor | null) {
    // Removed elements go back in place to fade out before positions are restored below. An older
    // page (or a fresh read: the page cursor changes, the first saved message too) and another reply
    // layout are not news: nothing fades. (A new chat's sent message, replaced by the saved one, is.)
    const head = (messages?: ChatMessage[]) => messages?.find(message => message.source !== "pending")?.id;
    const layoutChanged = replyLayoutChanged(previous, this.props);
    if (layoutChanged || (previous.messages?.length ?? 0) - (this.props.messages?.length ?? 0) >= GROUP_SIZE)
      this.parked.check(this.viewport.current, true);
    const quiet = layoutChanged || (previous.historyPage?.cursor ?? "") !== (this.props.historyPage?.cursor ?? "") ||
      (head(previous.messages) !== undefined && head(previous.messages) !== head(this.props.messages));
    this.fade?.flush(!quiet);
    if (previous.dockQuiet !== this.props.dockQuiet && this.props.dockQuiet) this.dockFade?.settle();
    this.dockFade?.flush(true);
    this.dockBoxes.clear();
    this.observeDock();
    const page = previous.historyPage, now = this.props.historyPage;
    if ((page?.cursor ?? "") !== (now?.cursor ?? "") || !!page?.hasOlder !== !!now?.hasOlder) this.readTurnIndex();
    const viewport = this.viewport.current;
    if (!viewport) return;
    this.parked.stream(viewport, !!this.props.working, this.props.messages?.length ?? 0);
    if (previous.messages === this.props.messages && !layoutChanged && previousState.error === this.state.error) {
      if (this.followLatest && this.fitDock()) {
        viewport.scrollTop = viewport.scrollHeight;
        this.lastScrollTop = viewport.scrollTop;
      } else if (!this.followLatest && previous.dockKey !== this.props.dockKey) {
        // A dock card/pill entered or left without messages changing: re-anchor to the new dock edge
        // so the ResizeObserver that follows does not shift the line being read by the pill's height.
        this.fitDock();
        this.recordBottom();
      }
      return;
    }
    this.observeContent();
    let shifted = false;
    if (this.followLatest) {
      this.fitDock();
      viewport.scrollTop = viewport.scrollHeight;
      shifted = true;
    }
    else if (anchor?.message.isConnected) {
      const kept = this.processAnchor(anchor), element = kept?.element ?? anchor.message;
      const box = viewport.getBoundingClientRect();
      const offset = element.getBoundingClientRect().top - box.top;
      const delta = offset - (kept?.offset ?? anchor.offset);
      if (Math.abs(delta) >= 0.5) {
        viewport.scrollTop += delta;
        shifted = true;
      }
      if (anchor.preResizeShift && Math.abs(anchor.preResizeShift) > 0.5) {
        this.fitDock();
        viewport.scrollTop += anchor.preResizeShift;
        shifted = true;
        if (this.readPlace) this.readPlace.offset -= box.top - this.readPlace.edge;
      }
      if (this.readPlace) this.readPlace.edge = box.top;
    } else if (anchor?.position && !this.restore) {
      // The pages it was in went (a fresh read: the reader was let go, its folder saved, the file replaced; not a rewind,
      // which keeps the oldest turns): read back to it.
      const oldest = previous.messages?.find(message => message.recordUuid)?.recordUuid;
      if (oldest && !this.props.messages?.some(message => message.recordUuid === oldest)) {
        readingStep("pages dropped", { before: previous.messages?.length ?? 0, after: this.props.messages?.length ?? 0 });
        this.restore = anchor.position;
        this.restoreRounds = this.restoreStalls = 0;
      }
    }
    this.lastScrollTop = viewport.scrollTop;
    const dockMoved = previous.dockKey !== this.props.dockKey
      || (!!this.bottomAnchor && Math.abs(this.visibleBottom(viewport.getBoundingClientRect()) - this.bottomAnchor.viewBottom) >= 0.5);
    if (this.followLatest || shifted || dockMoved) this.recordBottom();
    else if (!this.bottomAnchor?.element.isConnected) this.scheduleRecordBottom();
    if (this.revealUuid) this.revealLoaded();
    if (!this.resumeChecked) this.resumeReading();
    else if (this.restore) this.restoreReading();
  }

  scrollToLatest = () => {
    const viewport = this.viewport.current;
    this.held = undefined;
    this.restore = undefined;
    this.readPlace = undefined;
    if (!this.followLatest) this.props.onFollowLatest(true);
    this.followLatest = true;
    if (this.state.readingEarlier) this.setState({ readingEarlier: false });
    this.cancelRecordBottom();
    this.bottomAnchor = undefined;
    if (viewport) {
      viewport.scrollTop = viewport.scrollHeight;
      this.lastScrollTop = viewport.scrollTop;
    }
  };

  private loadEarlier = async () => {
    const page = this.props.historyPage;
    if (this.loading || !page?.hasOlder) return;
    this.loading = true;
    if (this.followLatest) this.props.onFollowLatest(false);
    this.followLatest = false;
    this.setState({ loading: true, readingEarlier: true, error: undefined });
    try {
      await this.props.loadEarlier(page.cursor);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.setState({ error: { cursor: page.cursor, message } });
    } finally {
      this.loading = false;
      // Also out of sight (a kept transcript, TranscriptSlots.tsx): it shows its state when it is back.
      this.setState({ loading: false });
    }
  };

  private onScroll = () => {
    const viewport = this.viewport.current;
    if (!viewport) return;
    this.parked.show(viewport);
    const top = viewport.scrollTop;
    const upwards = top < this.lastScrollTop;
    this.lastScrollTop = top;
    const readingEarlier = viewport.scrollHeight - top - viewport.clientHeight > 2;
    // The reader scrolls (a dot of the turn rail, a search match too) before the kept place is back: theirs wins.
    if (this.restore && this.userScrolling) this.restore = undefined;
    // While restoring a reading position (e.g. a connecting snapshot briefly empties the list or older pages are
    // loading), programmatic/clamped scroll events must not flip followLatest back to true.
    if (this.restore) return;
    // A scroll the reader did not make (zoom, a resized window or input box,
    // the browser restoring an offset) keeps the latest message in view.
    if (readingEarlier && this.followLatest && !this.userScrolling) {
      viewport.scrollTop = viewport.scrollHeight;
      this.lastScrollTop = viewport.scrollTop;
      return;
    }
    if (this.followLatest !== !readingEarlier) this.props.onFollowLatest(!readingEarlier);
    this.followLatest = !readingEarlier;
    if (this.state.readingEarlier !== readingEarlier) this.setState({ readingEarlier });
    // While something fades out and gives back its height, each frame moves the input area or the
    // content before the ResizeObserver corrects the position: the scroll that correction caused
    // must not take the moved line as the new anchor (only the reader's own scrolling does).
    if (this.userScrolling || performance.now() >= this.fadingUntil) this.scheduleRecordBottom();
    if (this.userScrolling) {
      const anchor = readingEarlier ? this.topAnchor(false) : null;
      this.readPlace = anchor ? { message: anchor.message, offset: anchor.offset, edge: viewport.getBoundingClientRect().top } : undefined;
    }
    if (upwards && top < 120) void this.loadEarlier();
  };

  /** Ctrl+F / ⌘F: open the search bar, or focus it again (text selected in the conversation becomes
   * the query). False when no conversation is shown (a new chat, the welcome page). */
  openSearch = () => {
    const viewport = this.viewport.current, selection = window.getSelection();
    if (!viewport?.querySelector(".conversation")) return false;
    const selected = selection && !selection.isCollapsed && viewport.contains(selection.anchorNode) ? selection.toString().trim() : "";
    const seed = selected && selected.length <= 200 && !/\n/u.test(selected) ? selected : undefined;
    if (!this.state.search) this.searchReturn = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    this.setState(state => ({ search: { request: (state.search?.request ?? 0) + 1, seed } }));
    return true;
  };

  private closeSearch = () => {
    const back = this.searchReturn;
    this.searchReturn = undefined;
    const target = back?.isConnected && back !== document.body ? back : this.props.dock?.querySelector("textarea");
    target?.focus({ preventScroll: true });
    this.setState({ search: undefined });
  };

  private visibleArea = () => {
    const box = this.viewport.current?.getBoundingClientRect();
    return box ? { top: box.top, bottom: this.visibleBottom(box) } : { top: 0, bottom: 0 };
  };

  /** A search match into view: first inside a box that scrolls by itself (an opened tool output or
   * thought, a wide formula), then up or down to the middle of the part of the conversation between
   * the search bar (`below`) and the input area. As the reader's own scrolling: the conversation
   * stops following the latest message. */
  private revealMatch = (range: Range, below: number) => {
    const viewport = this.viewport.current;
    let box = range.getBoundingClientRect();
    if (!viewport || (!box.width && !box.height)) return;
    for (let element = range.startContainer.parentElement; element && element !== viewport; element = element.parentElement) {
      const wide = element.scrollWidth > element.clientWidth + 1, tall = element.scrollHeight > element.clientHeight + 1;
      if (!wide && !tall) continue;
      const style = getComputedStyle(element), frame = element.getBoundingClientRect();
      if (wide && /auto|scroll/u.test(style.overflowX) && (box.left < frame.left || box.right > frame.right))
        element.scrollLeft += box.left - frame.left - (frame.width - box.width) / 2;
      if (tall && /auto|scroll/u.test(style.overflowY) && (box.top < frame.top || box.bottom > frame.bottom))
        element.scrollTop += box.top - frame.top - (frame.height - box.height) / 2;
      box = range.getBoundingClientRect();
    }
    const frame = viewport.getBoundingClientRect(), top = Math.max(frame.top, below), bottom = this.visibleBottom(frame);
    if (box.top >= top && box.bottom <= bottom) return;
    this.noteIntent();
    viewport.scrollTop += box.top - (top + bottom - box.height) / 2;
    this.onScroll();
  };

  /** The older turns for the rail, again whenever the history cursor moves (the main process keeps the
   * scan; pages read since only load some of those turns). A failed scan leaves the loaded turns alone. */
  private readTurnIndex() {
    const request = ++this.turnRequest, read = this.props.turnIndex;
    if (!this.props.historyPage?.hasOlder || !read) {
      if (this.state.older !== NO_SCAN) this.setState({ older: NO_SCAN });
      return;
    }
    void (async () => {
      try {
        const older = await read();
        if (this.mounted && request === this.turnRequest) this.setState({ older });
      } catch { /* the rail shows the loaded turns */ }
    })();
  }

  /** A dot of the rail: its prompt to the top of the view, reading older pages up to it first when needed.
   * As the reader's own scrolling: the conversation stops following the latest message. */
  private jumpToTurn = (turn: RailTurn) => {
    this.restore = undefined;
    if (turn.messageId) { this.revealUuid = undefined; this.revealMessage(turn.messageId); return; }
    const uuid = turn.uuid, load = this.props.loadThroughTurn;
    if (!uuid || !load || this.state.turnLoading) return;
    if (this.followLatest) this.props.onFollowLatest(false);
    this.followLatest = false;
    this.revealUuid = uuid;
    this.setState({ turnLoading: turn.key, turnFailed: undefined, readingEarlier: true });
    Promise.resolve().then(() => load(uuid)).then(() => {
      this.setState({ turnLoading: undefined });
      if (!this.mounted) return;
      this.revealLoaded();
    }, error => {
      if (this.revealUuid === uuid) this.revealUuid = undefined;
      this.setState({ turnLoading: undefined, turnFailed: { key: turn.key, message: error instanceof Error ? error.message : String(error) } });
    });
  };
  private revealLoaded() {
    const uuid = this.revealUuid, message = uuid ? this.props.messages?.find(item => item.recordUuid === uuid) : undefined;
    if (!message) return;
    this.revealUuid = undefined;
    this.revealMessage(message.id);
  }
  private revealMessage(id: string) {
    const viewport = this.viewport.current, element = viewport?.querySelector(`.message[data-message-id="${CSS.escape(id)}"]`);
    if (!viewport || !element) return;
    this.noteIntent();
    viewport.scrollTop += element.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 32;
    this.onScroll();
  }

  // Stable for the memoized messages: the props are new functions on every render of the window.
  private rewind = (uuid: string) => this.props.onRewind?.(uuid);
  private rewindRef: { current: ((uuid: string) => void) | undefined } = { current: undefined };
  private quote = (text: string) => this.props.onQuote?.(text);
  private openPath = (path: string, lines?: LineRange) => this.props.openArtifact({ path, lines });
  private openAttachment = (attachment: MessageAttachment) =>
    this.props.openArtifact(attachment.path ? { path: attachment.path } : { attachment });

  // Reuse elements for unchanged rows. Stable group boundaries keep their
  // parents, folds and selections in place across a history prepend.
  private rowCache = new WeakMap<ChatMessage, { node: ReactNode; sleeping?: boolean; duration?: number }>();
  private rowOptions?: string;
  private messageRows(messages: ChatMessage[]) {
    const { replyDetail, showThinkingAsText, turnTasks, onQuote } = this.props;
    const options = JSON.stringify([replyDetail, showThinkingAsText, !!onQuote]);
    if (options !== this.rowOptions) {
      this.rowOptions = options;
      this.rowCache = new WeakMap();
    }
    this.origin = groupOrigin(messages, this.origin);
    const start = this.origin?.start ?? 0;
    const groups: ReactNode[] = [];
    let rows: ReactNode[] = [];
    for (let i = 0; i < messages.length; i++) {
      const message = messages[i], last = i === messages.length - 1;
      const sleeping = last ? this.props.sleeping : undefined, duration = last ? this.props.sleepDurationMs : undefined;
      let row = this.rowCache.get(message);
      if (!row || row.sleeping !== sleeping || row.duration !== duration) {
        const node = <MessageDisplay key={message.id} message={message} replyDetail={replyDetail} showThinkingAsText={showThinkingAsText}
          sleeping={sleeping} sleepDurationMs={duration}
          onOpenPath={this.openPath} onOpenAttachment={this.openAttachment} onQuote={onQuote && this.quote} />;
        this.rowCache.set(message, row = { node, sleeping, duration });
      }
      rows.push(row.node);
      if (turnTasks?.id === message.id)
        rows.push(<ConversationTaskList key={`${message.id}#tasks`} tasks={turnTasks.tasks} turn />);
      if (last || (start + i + 1) % GROUP_SIZE === 0) {
        groups.push(<div key={Math.floor((start + i) / GROUP_SIZE)} className="transcript-group">{rows}</div>);
        rows = [];
      }
    }
    // Keep one empty group ahead. Appending or withdrawing a turn across
    // a boundary now adds/removes the actual messages in a mounted parent,
    // so the fade observer can pair drafts and measure each departing row.
    if (messages.length) groups.push(<div key={Math.floor((start + messages.length - 1) / GROUP_SIZE) + 1}
      className="transcript-group" />);
    return groups;
  }

  shouldComponentUpdate(nextProps: Props, nextState: State): boolean {
    return nextState !== this.state || shouldTranscriptUpdate(this.props, nextProps);
  }

  render() {
    this.rewindRef.current = this.props.onRewind ? this.rewind : undefined;
    const { workspace, messages, historyPage, children } = this.props;
    const cwd = workspace?.cwd ?? "";
    const error = this.state.error?.cursor === historyPage?.cursor ? this.state.error?.message : undefined;
    // Replies' end times and the turn rail's card in this conversation's zone (its machine's, when so chosen).
    return (<ConversationClock workspace={workspace}>
      <div className="transcript-area" ref={this.area}>
        <div className="conversation-scroll" ref={this.viewport} onScroll={this.onScroll}
          role="region" aria-label={t('composer.messages')} tabIndex={0}
          onPointerDown={() => { this.pointerHeld = true; this.pointerAt = performance.now(); this.noteIntent(); }}
          onTouchMove={this.noteIntent}
          onKeyDown={event => {
            // Keys here scroll or open blocks; typing happens in the input box.
            this.noteIntent();
            if (historyPage?.hasOlder && event.target === event.currentTarget && event.currentTarget.scrollTop <= 0 &&
              (event.key === "PageUp" || event.key === "ArrowUp")) {
              event.preventDefault();
              if (!event.repeat) void this.loadEarlier();
            }
          }}
          onWheel={event => {
            this.noteIntent();
            if (event.deltaY < 0 && event.currentTarget.scrollTop <= 0) void this.loadEarlier();
          }}>
          {/* Keyed: React would otherwise reuse the welcome's div, and the messages would look newly added. */}
          {messages?.length || this.props.tasks?.length || historyPage?.hasOlder ? <div key="conversation" className="conversation">
            <div className="conversation-intro">
              <span>{workspace?.kind === "ssh" ? <Server size={12} /> : <Laptop size={12} />}
                {workspace?.kind === "ssh" ? workspace.host : t('workbench.local')}</span>
              <span className="intro-dot">·</span>
              <span title={cwd}>{cwd.length > 35 ? `…${cwd.slice(-34)}` : cwd}</span>
            </div>
            {historyPage?.hasOlder && <div className="history-page-control" aria-busy={this.state.loading}>
              <button type="button" aria-disabled={this.state.loading} onClick={() => void this.loadEarlier()}>
                <ArrowUp size={14} aria-hidden="true" />
                {t(this.state.loading ? 'composer.loadingEarlier' : error ? 'composer.retryEarlier' : 'composer.loadEarlier')}
              </button>
              {error && <span className="history-page-error" role="alert">{error}</span>}
            </div>}
            <ScrollHold.Provider value={this.holdPlace}><ArtifactReferenceScope workspace={workspace} sessionId={this.props.sessionId}>
              <RewindHandlerRefContext.Provider value={this.rewindRef}><RewindEnabledContext.Provider value={!!this.props.onRewind}>
              {messages && this.messageRows(messages)}
              </RewindEnabledContext.Provider></RewindHandlerRefContext.Provider>
            </ArtifactReferenceScope></ScrollHold.Provider>
            <ConversationTaskList tasks={this.props.tasks} />
            <div className="conversation-end" />
          </div> : children}
        </div>
        {!!messages?.length && <TurnRail messages={messages} older={this.state.older} viewport={this.viewport}
          loading={this.state.turnLoading} failed={this.state.turnFailed} onJump={this.jumpToTurn} />}
        {this.props.overlay}
        {this.state.search && this.viewport.current && <ConversationSearch viewport={this.viewport.current} focusRequest={this.state.search.request}
          seed={this.state.search.seed} hasOlder={!!historyPage?.hasOlder} loadingEarlier={this.state.loading} loadEarlier={() => void this.loadEarlier()}
          visible={this.visibleArea} reveal={this.revealMatch} onClose={this.closeSearch} />}
        {this.state.readingEarlier && !!messages?.length && <button type="button" className="scroll-latest" aria-label={t('composer.scrollLatest')}
          onClick={this.scrollToLatest}><ArrowDown size={16} />{t('composer.latest')}</button>}
      </div>
    </ConversationClock>);
  }
}
