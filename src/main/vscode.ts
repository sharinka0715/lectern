import { spawn } from 'node:child_process';
import { access, constants, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { t } from '../shared/i18n';

export type VsCodeOpenTarget =
  | { transport: 'local'; kind: 'file' | 'directory'; path: string; line?: number }
  | { transport: 'ssh'; host: string; port?: number; kind: 'file' | 'directory'; path: string };

export interface DetectVsCodeOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  home?: string;
  exists?: (file: string) => Promise<boolean>;
}

const asciiControl = /[\x00-\x1f\x7f]/;

async function isExecutableFile(file: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    const info = await stat(file);
    if (!info.isFile()) return false;
    if (platform === 'win32') return true;
    await access(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function pathEntries(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const raw = env.PATH ?? env.Path ?? '';
  const sep = platform === 'win32' ? ';' : ':';
  return raw.split(sep).map(item => item.trim()).filter(Boolean);
}

/** Candidate executable paths for stable VS Code on the current OS (ordered by reliability). */
export function vsCodeCandidates(options: Pick<DetectVsCodeOptions, 'platform' | 'env' | 'home'> = {}): string[] {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? homedir();
  const dirs = pathEntries(env, platform);
  const candidates: string[] = [];
  const push = (candidate: string | undefined) => {
    if (candidate && !candidates.includes(candidate)) candidates.push(candidate);
  };

  if (platform === 'darwin') {
    push('/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code');
    if (home) push(path.posix.join(home, 'Applications', 'Visual Studio Code.app', 'Contents', 'Resources', 'app', 'bin', 'code'));
    for (const dir of [...dirs, '/opt/homebrew/bin', '/usr/local/bin']) push(path.posix.join(dir, 'code'));
  } else if (platform === 'win32') {
    const winJoin = path.win32.join;
    const roots = [
      env.LOCALAPPDATA ? winJoin(env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code') : undefined,
      env.ProgramFiles ? winJoin(env.ProgramFiles, 'Microsoft VS Code') : undefined,
      env['ProgramFiles(x86)'] ? winJoin(env['ProgramFiles(x86)'], 'Microsoft VS Code') : undefined,
    ];
    for (const root of roots) if (root) push(winJoin(root, 'Code.exe'));
    for (const root of roots) if (root) push(winJoin(root, 'bin', 'code.cmd'));
    for (const dir of dirs) {
      push(winJoin(dir, 'code.cmd'));
      push(winJoin(dir, 'code.exe'));
    }
  } else {
    for (const dir of dirs) push(path.posix.join(dir, 'code'));
    push('/usr/bin/code');
    push('/usr/local/bin/code');
    push('/usr/share/code/bin/code');
    push('/snap/bin/code');
  }
  return candidates;
}

/**
 * Detects whether stable VS Code is installed and returns its CLI executable path.
 * Honors `LECTERN_VSCODE_CLI` for testing (`""` / `"none"` forces unavailable).
 */
export async function detectVsCode(options: DetectVsCodeOptions = {}): Promise<string | undefined> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const check = options.exists ?? (file => isExecutableFile(file, platform));

  const override = env.LECTERN_VSCODE_CLI;
  if (override !== undefined) {
    const trimmed = override.trim();
    if (!trimmed || trimmed.toLowerCase() === 'none') return undefined;
    return (await check(trimmed)) ? trimmed : undefined;
  }

  for (const candidate of vsCodeCandidates({ platform, env, home: options.home })) {
    if (await check(candidate)) {
      // On Windows, prefer sibling `..\Code.exe` over `bin\code.cmd` so we can spawn without cmd.exe.
      if (platform === 'win32' && /\\bin\\code\.cmd$/i.test(candidate)) {
        const directExe = path.win32.resolve(path.win32.dirname(candidate), '..', 'Code.exe');
        if (await check(directExe)) return directExe;
      }
      return candidate;
    }
  }
  return undefined;
}

/** Percent-encodes a POSIX absolute path segment-by-segment for `vscode-remote://` URIs. */
export function encodeRemotePath(absPath: string): string {
  if (!absPath || !absPath.startsWith('/') || asciiControl.test(absPath)) {
    throw new Error(t('main.vsCodeInvalidPath'));
  }
  const normalized = path.posix.normalize(absPath);
  if (!normalized.startsWith('/')) throw new Error(t('main.vsCodeInvalidPath'));
  return normalized.split('/').map(segment => encodeURIComponent(segment)).join('/');
}

/** Builds a `vscode-remote://ssh-remote+<host><path>` URI for VS Code Remote-SSH. */
export function vsCodeRemoteUri(host: string, absPath: string): string {
  const trimmed = host.trim();
  if (!trimmed || asciiControl.test(trimmed) || /\s/.test(trimmed)) {
    throw new Error(t('main.invalidSshMachine'));
  }
  return `vscode-remote://ssh-remote+${encodeURIComponent(trimmed)}${encodeRemotePath(absPath)}`;
}

/** Builds CLI arguments passed to the `code` executable for a local or SSH target. */
export function buildVsCodeArgs(target: VsCodeOpenTarget): string[] {
  if (target.transport === 'local') {
    if (!target.path || asciiControl.test(target.path)) throw new Error(t('main.vsCodeInvalidPath'));
    if (target.kind === 'file' && target.line !== undefined && Number.isInteger(target.line) && target.line > 0) {
      return ['--goto', `${target.path}:${target.line}`];
    }
    return [target.path];
  }
  const uri = vsCodeRemoteUri(target.host, target.path);
  return [target.kind === 'directory' ? '--folder-uri' : '--file-uri', uri];
}

/** Reads the resolved SSH port for `host` from `ssh -G` without connecting. Returns undefined if ssh cannot be queried. */
export function querySshConfiguredPort(host: string, sshConfigPath?: string): Promise<number | undefined> {
  return new Promise(resolve => {
    const args = ['-G', ...(sshConfigPath ? ['-F', sshConfigPath] : []), host];
    const child = spawn('ssh', args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let output = '';
    const timer = setTimeout(() => { child.kill(); resolve(undefined); }, 5000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => { if (output.length < 262_144) output += chunk; });
    child.on('error', () => { clearTimeout(timer); resolve(undefined); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) { resolve(undefined); return; }
      const match = /^port (\d+)$/m.exec(output);
      resolve(match ? Number(match[1]) : 22);
    });
  });
}

/**
 * Ensures an SSH target with an explicit Lectern port matches what VS Code's `~/.ssh/config` resolves,
 * since `vscode-remote://ssh-remote+<host>` does not pass custom ports inline.
 */
export async function assertVsCodeSshPortCompatible(
  host: string,
  port: number | undefined,
  queryPort: (host: string) => Promise<number | undefined> = h => querySshConfiguredPort(h),
): Promise<void> {
  if (port === undefined) return;
  const configured = await queryPort(host);
  if (configured !== undefined && configured !== port) {
    throw new Error(t('main.vsCodeSshPortMismatch', { host, port, configured }));
  }
}

/** Launches VS Code detached with clean Electron env vars so it opens independently of Lectern. */
export async function launchVsCode(executable: string, args: string[], platform: NodeJS.Platform = process.platform): Promise<void> {
  const env = { ...process.env };
  // Never leak Electron's node-mode flags from Lectern into VS Code's own Electron binary.
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  const isWinBatch = platform === 'win32' && /\.(?:cmd|bat)$/i.test(executable);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      shell: isWinBatch,
      env,
    });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
