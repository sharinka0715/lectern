// The activity bar's views (src/renderer/ActivityBar.tsx): clicking the view already shown hides the side bar, as
// in VS Code, and the side bar also follows the CLI of the conversation in front by itself. Tests that only want a
// view's machines and folders in sight use this rather than clicking its tab.

/** Shows the side bar with the view named `name` (Claude Code, Antigravity or Codex). */
export async function showAgentView(page, name) {
  const tab = page.getByRole('tab', { name, exact: true });
  const sidebar = page.locator('#workspace-sidebar');
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await tab.getAttribute('aria-selected') === 'true' && await sidebar.isVisible()) return;
    await tab.click();
  }
  await sidebar.waitFor();
}
