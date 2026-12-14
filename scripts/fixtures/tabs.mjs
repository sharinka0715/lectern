// Conversation tabs and VS Code's preview tabs (UI v3 T02): a single click in the sidebar opens a conversation in the
// pane's one preview tab (its title in italics), which the next single click replaces; a double click keeps it. Tests
// that need several tabs open them with openKept; the ones about the preview tab itself check it with expectPreview.

/** The sidebar row of a conversation (the first one: a pinned conversation is listed twice). */
const rowOf = (page, row) => typeof row === 'string' ? page.locator(`.session-row[data-session-id="${row}"]`).first() : row;

/** Opens a conversation from the sidebar to stay (a double click on its row): `row` is its session id, or its row. */
export async function openKept(page, row) {
  await rowOf(page, row).dblclick();
}

/** The title of `view`'s preview tab (null: none), read from the page. */
export const previewTitle = (page, view = 'primary') => page.evaluate(view => document.querySelector(
  `.desk-pane[data-view="${view}"] .editor-tabbar .chat-tab[data-preview] .chat-tab-title`)?.textContent ?? null, view);

/** Waits until `view`'s preview tab is the one titled `title` (null: until it has none), its title in italics. */
export async function expectPreview(page, view, title, { timeout = 10000 } = {}) {
  let seen;
  for (const until = Date.now() + timeout; Date.now() < until; await page.waitForTimeout(100)) {
    seen = await page.evaluate(view => [...document.querySelectorAll(`.desk-pane[data-view="${view}"] .editor-tabbar .chat-tab[data-preview]`)]
      .map(tab => ({ title: tab.querySelector('.chat-tab-title')?.textContent ?? '', style: getComputedStyle(tab.querySelector('.chat-tab-title')).fontStyle })), view);
    if (title === null ? !seen.length : seen.length === 1 && seen[0].title === title) break;
  }
  if (title === null ? seen.length : !(seen.length === 1 && seen[0].title === title))
    throw new Error(`${view}: the preview tab is ${JSON.stringify(seen)}, not ${JSON.stringify(title)}`);
  if (title !== null && seen[0].style !== 'italic') throw new Error(`${view}: the preview tab's title is not in italics (${seen[0].style})`);
}
