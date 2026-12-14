// The window's side panel (UI v3, T03) for desktop tests: files, a conversation's 活动 and 文件 lists, and its tasks,
// each in a tab. Hidden tabs keep their content mounted but not laid out (React's <Activity>): look for visible ones.

/** The side panel (one for the window, right of the conversations). */
export const sidePanel = page => page.locator('aside.side-panel');
/** The file shown in the side panel. */
export const sideFile = page => page.locator('aside.side-panel .artifact-drawer:visible');
/** A tab of the side panel by its title. */
export const sideTab = (page, title) => page.locator('aside.side-panel .side-tabs .chat-tab')
  .filter({ has: page.locator('.chat-tab-title', { hasText: title instanceof RegExp ? title : new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }) });
/** The task list of the conversation's 活动 tab, when shown. */
export const taskList = page => page.locator('aside.side-panel .task-column-list');

/** Shows the 活动 tab of the focused pane's conversation (its 「活动」 button, or its tab when open already). */
export async function showTaskList(page, pane = page.locator('.desk-pane[data-active="true"]').first()) {
  const list = taskList(page);
  if (await list.isVisible()) return list;
  const tab = sideTab(page, /^(活动|Activity)$/);
  if (await tab.count()) await tab.first().locator('.chat-tab-main').click();
  else await pane.locator('.editor-actions').getByRole('button', { name: /^(查看会话活动|Show conversation activity)$/ }).click();
  await list.waitFor();
  return list;
}
/** Closes every tab of the side panel: it goes. */
export async function closeSide(page) {
  const tabs = page.locator('aside.side-panel .side-tabs .chat-tab');
  while (await tabs.count()) await tabs.first().locator('.chat-tab-close').click();
  await sidePanel(page).waitFor({ state: 'detached' });
}
/**
 * The focused pane's conversation's 活动 tab in a group of its own below the shown tab (opened when needed), so the list
 * and what it opens both show: with two groups, a list opens its tasks in the other group. The panel may hold other
 * conversations' 活动 tabs too (each titled 活动): the pane's 活动 button, pressed while its own list shows, finds this one.
 * Returns that list.
 */
export async function besideTaskList(page, pane = page.locator('.desk-pane[data-active="true"]').first()) {
  const button = pane.locator('.editor-actions').getByRole('button', { name: /^(查看会话活动|Show conversation activity)$/ });
  const groups = page.locator('aside.side-panel .side-group');
  if (await button.getAttribute('aria-pressed') !== 'true') await button.click();
  await button.and(page.locator('[aria-pressed="true"]')).waitFor();
  // Opened or shown, it is the shown tab of the active group (opening or showing a tab makes its group the active one).
  const active = page.locator('aside.side-panel .side-group[data-active]');
  if (await groups.count() < 2) {
    await active.locator('.chat-tab[data-shown]').click({ button: 'right' });
    await page.locator('.context-menu').getByRole('menuitem', { name: /^(拆到下方|Split down)$/ }).click();
    await groups.nth(1).waitFor();
  }
  // Split off, it is shown in the new group, the active one. Later opens may make the other group active: by its index.
  const at = await groups.evaluateAll(all => all.findIndex(group => group.hasAttribute('data-active')));
  const list = groups.nth(at).locator('.task-column-list:visible');
  await list.waitFor();
  return list;
}
