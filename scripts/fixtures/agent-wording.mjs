// Where an Antigravity CLI or Codex CLI conversation's desktop e2e checks that nothing reads another CLI's name: the
// chat pane's text and everything it offers on hover or to assistive technology (titles, labels, tooltips,
// placeholders), and any open dialog, menu or tooltip. The sidebar's tab strip (which names the other CLIs to switch to them) is not part of it.
const ATTRIBUTES = ['title', 'aria-label', 'placeholder', 'data-tip', 'data-tip-detail', 'data-tip-card', 'aria-description', 'aria-valuetext'];

/** Each "Claude" the page shows there, with a little context; [] when there is none. */
export function claudeMentions(page) {
  return cliMentions(page, ['Claude']);
}
/** Each of `names` (other CLIs' names: "Claude", "Antigravity") the page shows there, with a little context. */
export function cliMentions(page, names) {
  return page.evaluate(({ attributes, names }) => {
    const hits = [], pattern = new RegExp(`.{0,40}(?:${names.join('|')}).{0,40}`, 'su'), any = new RegExp(names.join('|'));
    for (const root of document.querySelectorAll('main.main-area, [data-task-column], dialog[open], .context-menu, [role="tooltip"]')) {
      const text = pattern.exec(root.innerText ?? '')?.[0];
      if (text) hits.push(`text: ${text}`);
      for (const element of [root, ...root.querySelectorAll('*')]) for (const name of attributes) {
        const value = element.getAttribute(name);
        if (value && any.test(value)) hits.push(`${name}: ${value.slice(0, 160)}`);
      }
    }
    return hits;
  }, { attributes: ATTRIBUTES, names });
}
