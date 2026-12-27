// The sidebar's 4-state harness switcher (src/renderer/HarnessSwitch.tsx): 全部对话, Claude Code, Antigravity, Codex.
// Tests that want a specific CLI's machines and folders in sight ensure the sidebar is open and select that view.

const viewIdOf = name => ({ '全部对话': 'all', '全部': 'all', 'Claude Code': 'claude', 'Claude': 'claude', 'Antigravity': 'agy', 'Antigravity CLI': 'agy', 'Codex': 'codex', 'Codex CLI': 'codex' })[name] ?? name;

/** Shows the side bar with the view named `name` (全部对话, Claude Code, Antigravity or Codex). */
export async function showAgentView(page, name) {
  const sidebar = page.locator('#workspace-sidebar');
  if (!await sidebar.isVisible()) {
    await page.locator('.nav-handle').click();
    await sidebar.waitFor();
  }
  const radio = page.locator(`.hs-view[data-view="${viewIdOf(name)}"]`);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await radio.getAttribute('aria-checked') === 'true') return;
    await radio.click();
  }
}
