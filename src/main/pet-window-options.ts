/**
 * How the desktop pet's window takes a click. A click on a window of an app in the background activates the app, and
 * on macOS AppKit then brings back the app's key window: Lectern's main window jumped in front of the windows the user
 * had over it at a single click on the pet, though the pet window cannot become key itself (focusable: false). A
 * non-activating panel (Electron's `type: 'panel'`: NSWindowStyleMaskNonactivatingPanel) takes the click without
 * activating Lectern, so a single click only toggles the pet's own panel; a double click (showMain → bringForward,
 * which focuses the app) still brings the main window forward. Windows and Linux: focusable: false already keeps the
 * click from activating Lectern (WS_EX_NOACTIVATE on Windows).
 */
export function petWindowBehavior(platform: NodeJS.Platform): { focusable: false; type?: 'panel' } {
  return platform === 'darwin' ? { focusable: false, type: 'panel' } : { focusable: false };
}

// The panel type also changes which desktops (Spaces) the window joins; applyWorkspaces sets that from the pet's
// preferences (every desktop, over full-screen apps if chosen) right after the window is made, as before.
