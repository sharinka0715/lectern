export type DownloadMode = 'open' | 'saveAs';

export type DownloadStatus = 'preparing' | 'downloading' | 'done' | 'cancelled' | 'error';

export interface DownloadOptions {
  /** 'open' (default): save into Lectern's default download folder and auto-open; 'saveAs': show native Save dialog. */
  mode?: DownloadMode;
}

export interface DownloadItem {
  id: string;
  name: string;
  totalBytes?: number;
  receivedBytes: number;
  /** Smoothed transfer speed in bytes/sec while downloading. */
  speedBps?: number;
  status: DownloadStatus;
  /** Final saved path on this computer. */
  destination?: string;
  autoOpen: boolean;
  /** True when auto-open was skipped for an executable file and revealed in folder instead. */
  revealedInstead?: boolean;
  error?: string;
  startedAt: number;
  finishedAt?: number;
}

const UNSAFE_AUTO_OPEN_EXT = /\.(?:sh|bash|zsh|fish|csh|ksh|command|tool|app|action|workflow|pkg|mpkg|dmg|iso|exe|msi|msp|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|scr|com|pif|jar|reg|cpl|hta|run|appimage|deb|rpm)$/i;

/** Executable/installer formats are never auto-launched after download; they are revealed in Finder/File Manager instead. */
export function isUnsafeAutoOpenFilename(name: string): boolean {
  return UNSAFE_AUTO_OPEN_EXT.test(name.trim());
}

/** Sanitize a remote or attachment filename into a safe single-segment basename on this computer. */
export function safeDownloadFilename(name: string): string {
  const base = name.replace(/^.*[\\/]/, '');
  const clean = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '');
  return clean && clean !== '.' && clean !== '..' ? clean : 'download';
}
