// Splitting the window without per-pane split buttons (src/renderer/App.tsx, CommandCenter.tsx): the command center's
// actions open another conversation beside the shown one, close the focused pane, or switch the split's direction.
// Dragging a tab or a sidebar conversation to an edge and a tab's menu split too; tests that need those use them.

const labels = {
  openBeside: /^(并排打开对话|Open conversations side by side)$/,
  closePane: /^(关闭此分屏|Close this pane)$/,
  toggleDirection: /^(切换分屏方向|Switch split direction)$/,
};

/** Runs one of the command center's actions, found by its label (a regular expression matching the whole label). */
export async function runAction(page, label) {
  await page.locator('.window-titlebar').getByRole('button', { name: /^(命令中心|Command center)$/ }).click();
  const pick = page.getByRole('dialog', { name: /^(命令中心|Command center)$/ });
  await pick.getByRole('combobox').fill('>');
  await pick.locator('[role="option"][data-kind="action"]').filter({ has: page.locator('.quick-pick-label', { hasText: label }) }).click();
  await pick.waitFor({ state: 'hidden' });
}

/** Another conversation beside the shown one (what the pane's old split button did). */
export const openBeside = page => runAction(page, labels.openBeside);

/** Switches the split between side by side and one above the other. */
export const toggleDirection = page => runAction(page, labels.toggleDirection);

/** Closes the pane `view` (primary or secondary): it takes the focus first, by its conversation's title. */
export async function closePane(page, view) {
  const pane = page.locator(`.desk-pane[data-view="${view}"]`);
  await pane.locator('.editor-breadcrumbs .topbar-title').click();
  await page.waitForFunction(view => document.querySelector(`.desk-pane[data-view="${view}"]`)?.dataset.active === 'true', view);
  await runAction(page, labels.closePane);
}
