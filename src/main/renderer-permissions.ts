import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** One of the app's own resources: a file in the packaged renderer folder, or (development) from the dev server. */
export function isAppUrl(url: string, rendererDir: string, devUrl?: string): boolean {
  try {
    if (url.startsWith('file:')) {
      const relative = path.relative(rendererDir, fileURLToPath(url));
      return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
    }
    if (devUrl && /^(?:https?|wss?):/.test(url)) return new URL(url.replace(/^ws/, 'http')).origin === new URL(devUrl).origin;
  } catch { /* Reject malformed URLs. */ }
  return false;
}

export interface PermissionAsk {
  permission: string;
  /** The asking page is the main window's (not the pet's, a preview's or another window's). */
  mainWindow: boolean;
  mainFrame: boolean;
  url: string;
}

/** Every web permission stays refused except `local-fonts` for the main window's own page: Settings › Appearance › Fonts
 * lists the installed families with window.queryLocalFonts() for the custom font pickers. */
export function rendererPermission({ permission, mainWindow, mainFrame, url }: PermissionAsk, rendererDir: string, devUrl?: string) {
  return permission === 'local-fonts' && mainWindow && mainFrame && isAppUrl(url, rendererDir, devUrl);
}
