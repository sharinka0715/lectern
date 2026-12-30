// Groups always have stable React keys. Prepending a page with an arbitrary
// number of messages must not move the existing rows to new parents.
export const GROUP_SIZE = 16;
type Origin = { first: string; start: number; middle: string; index: number };

export function groupOrigin(messages: readonly { id: string }[], previous?: Origin): Origin | undefined {
  if (!messages.length) return;
  const first = messages[0].id;
  if (previous?.first === first) return previous;
  let start = 0;
  if (previous) {
    const at = messages.findIndex(m => m.id === previous.first);
    if (at >= 0) start = previous.start - at;
    else {
      // The partial message at the head may have been replaced.
      const middle = messages.findIndex(m => m.id === previous.middle);
      if (middle >= 0) start = previous.index - middle;
    }
  }
  const mid = messages.length >> 1;
  return { first, start, middle: messages[mid].id, index: start + mid };
}

// The theme and reading preferences can change while this tab is parked.
function textMetrics() {
  const root = document.documentElement;
  const keys = ['--font-sans', '--font-mono', '--ui-font-size', '--ui-spacing', '--tool-summary-font-size', '--chat-line-height'];
  return [root.lang, ...keys.map(name => root.style.getPropertyValue(name))].join('\0');
}

/** Keep a parked transcript's measured geometry. On a first open everything
 * lays out normally. On return Chromium can skip the interiors of distant
 * groups. Do not estimate heights from text, row counts or a global average. */
export class ParkedTranscript {
  private width = 0;
  private metrics = '';
  private workingRows = 0;

  // The first output can arrive while a long history has never been
  // parked. Reuse its offscreen geometry for the rest of the turn. Do
  // not repeat the measurement on every fragment or while scrolling.
  stream(viewport: HTMLElement | null, working: boolean, rows: number) {
    const chunk = 8 * GROUP_SIZE;
    if (!working || rows < chunk) { this.workingRows = 0; return; }
    if (this.width && Math.abs(rows - this.workingRows) < chunk) return;
    this.park(viewport);
    this.workingRows = rows;
  }

  park(viewport: HTMLElement | null) {
    if (!viewport?.isConnected) return;
    const content = viewport.firstElementChild;
    if (!content) return;
    const blocks = [...content.querySelectorAll<HTMLElement>(':scope > .transcript-group')];
    // Leave short transcripts alone. The last group is an empty spare.
    if (blocks.length < 9) return this.check(viewport, true);
    const width = content.getBoundingClientRect().width;
    if (!width) return;
    this.width = width;
    this.metrics = textMetrics();
    const view = viewport.getBoundingClientRect();
    // Batch all reads before writes. Keep both ends (paging, streaming)
    // and the visible groups fully laid out.
    const rects = blocks.map(block => block.getBoundingClientRect());
    blocks.forEach((block, i) => {
      const { top, bottom, height } = rects[i];
      if (!i || i >= blocks.length - 2 || !height || (bottom > view.top && top < view.bottom)) return;
      block.style.containIntrinsicBlockSize = `auto ${height}px`;
      block.style.contentVisibility = 'auto';
    });
  }

  // A width change affects wrapping throughout. Recompute before restoring a
  // reading position, including when a side panel changed in another tab.
  check(viewport: HTMLElement | null, reset = false) {
    const content = viewport?.firstElementChild;
    if (!this.width || !content) return;
    if (!reset && content.getBoundingClientRect().width === this.width && this.metrics === textMetrics()) return;
    this.width = 0;
    for (const block of content.querySelectorAll<HTMLElement>(':scope > .transcript-group')) reveal(block);
  }

  // A fast scroll or a search jump can outrun Chromium's visibility check by
  // two frames. Lift containment immediately for all groups entering the view.
  show(viewport: HTMLElement | null) {
    if (!this.width || !viewport) return;
    const blocks = viewport.getElementsByClassName('transcript-group');
    const box = viewport.getBoundingClientRect();
    let lo = 0, hi = blocks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (blocks[mid].getBoundingClientRect().bottom <= box.top) lo = mid + 1;
      else hi = mid;
    }
    let end = lo;
    while (end < blocks.length && blocks[end].getBoundingClientRect().top < box.bottom) end++;
    for (; lo < end; lo++) reveal(blocks[lo] as HTMLElement);
  }
}

function reveal(block: HTMLElement) {
  if (!block.style.contentVisibility) return;
  block.style.removeProperty('content-visibility');
  block.style.removeProperty('contain-intrinsic-block-size');
}

// The two binary searches on scroll must not synchronously lay out every
// group they probe just to exclude a message far outside the viewport.
export function messageEdge(message: Element, edge: 'top' | 'bottom', line: number) {
  const block = message.parentElement;
  if (block?.style.contentVisibility === 'auto') {
    const box = block.getBoundingClientRect();
    if (box.bottom <= line) return box.bottom;
    if (box.top > line) return box.top;
  }
  return message.getBoundingClientRect()[edge];
}
