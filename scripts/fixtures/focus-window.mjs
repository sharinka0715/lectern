// The app window focused, as a reader's is: Lectern takes read receipts only from a visible, focused window
// (src/main/index.ts windowReadable). Automated runs show it without focus (silent-windows.ts), which macOS honours: a
// test that checks unread marks there focuses it first, or every reply shown counts as unread once it leaves.
import assert from 'node:assert/strict';

/** Focus the main window of `app` (Playwright's ElectronApplication) whose page is `page`; retried for up to 5 s. */
export async function focusWindow(app, page) {
  const nativeWindow = await app.browserWindow(page);
  for (const end = Date.now() + 5000; ; await page.waitForTimeout(250)) {
    await app.evaluate(({ app: electron }) => electron.focus({ steal: true }));
    await nativeWindow.evaluate(w => { w.show(); w.focus(); });
    if (await nativeWindow.evaluate(w => w.isVisible() && !w.isMinimized() && w.isFocused())) return;
    assert.ok(Date.now() < end, 'the window takes the focus');
  }
}
