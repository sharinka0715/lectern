// Where an Antigravity CLI conversation's desktop e2e checks that nothing reads "Claude": the chat pane's text and
// everything it offers on hover or to assistive technology (titles, labels, tooltips, placeholders), and any open
// dialog, menu or tooltip. The sidebar's tab strip (which names Claude Code to switch to it) is not part of it.
const ATTRIBUTES = ['title', 'aria-label', 'placeholder', 'data-tip', 'data-tip-detail', 'data-tip-card', 'aria-description', 'aria-valuetext'];

/** Each "Claude" the page shows there, with a little context; [] when there is none. */
export function claudeMentions(page) {
  return page.evaluate(attributes => {
    const hits = [];
    for (const root of document.querySelectorAll('main.main-area, [data-task-column], dialog[open], .context-menu, [role="tooltip"]')) {
      const text = /.{0,40}Claude.{0,40}/su.exec(root.innerText ?? '')?.[0];
      if (text) hits.push(`text: ${text}`);
      for (const element of [root, ...root.querySelectorAll('*')]) for (const name of attributes) {
        const value = element.getAttribute(name);
        if (value && /Claude/.test(value)) hits.push(`${name}: ${value.slice(0, 160)}`);
      }
    }
    return hits;
  }, ATTRIBUTES);
}
