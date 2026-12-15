// What a machine needs before Lectern can run Claude Code on it: `tmux` and `claude`,
// looked up with the same PATH Lectern launches sessions with (shellEnvironment in
// src/backend/transport.ts). The backend probes each machine once (host-probe.ts);
// this module says what is missing and which install commands fit its system.
import { allTranslations, joinList, t, type MessageKey, type MessageParams, agentWords } from './i18n';
import { CLI_INFO, CLI_KINDS, type CliKind } from './cli-kinds';

/** tmux, and each CLI's executable: named as the CLI is in code (claude, agy, codex). */
export type HostTool = 'tmux' | CliKind;
/** Which CLI a folder's conversations run in (Workspace.agent); Claude Code when absent. */
export type HostAgent = CliKind;
/** Display order. */
export const hostTools: readonly HostTool[] = ['tmux', 'claude'];
export const toolName = (tool: HostTool) => tool === 'tmux' ? 'tmux' : CLI_INFO[tool].cli;
/** The CLIs the host check looks for (backend/host-probe.ts). */
export const PROBED_CLIS: readonly CliKind[] = ['claude', 'agy', 'codex'];
/** The oldest Claude Code release the compatibility matrix tests: npm's `stable` dist-tag when this release was
 * made (scripts/cc-matrix/versions.mjs tests stable, latest and next). Raise it to the then-current stable before
 * each release; an older Claude Code only gets a notice (the user's choice, 2026-12-11). */
export const OLDEST_TESTED_CLAUDE = '2.1.345';
/** The Antigravity CLI release Lectern's tests ran with (only the latest is tested; CI warns when it installs another). */
export const TESTED_AGY = '1.5.31';
/** The Codex CLI release Lectern's tests ran with (only npm's latest is tested; CI warns when it installs another). */
export const TESTED_CODEX = '0.177.4';

export interface HostToolState {
  /** Absolute path on the launch PATH; absent when the tool is not found there. */
  path?: string;
  /** First line of `tmux -V` or `claude --version`. */
  version?: string;
  /** Executables of this name in common install directories outside the launch PATH. */
  elsewhere?: string[];
  /** Several nvm installations and none on PATH: Lectern will not pick one. */
  ambiguous?: string[];
  /** Set in Settings → CLI locations: the file Lectern runs, whatever else is found. */
  configured?: string;
  /** Where the machine's login shell finds it, as a new terminal would (backend/login-shell.ts). */
  shellPath?: string;
  /** Found or set, but Lectern cannot use it: counts as missing (missingTools). */
  problem?: HostToolProblem;
}
/** Why a CLI cannot be used: the path set for it is no file, or not executable; or it does not run in Lectern's
 * commands (`--version` fails or hangs), or another file of its name comes first on the PATH (`detail`: that path). */
export interface HostToolProblem { reason: 'missing' | 'notFile' | 'notExecutable' | 'failed' | 'timedOut' | 'shadowed'; detail?: string }
/** The machine's login shell, asked where the CLIs are with the host check. */
export interface HostShell { path?: string; state: 'ran' | 'unsupported' | 'none' | 'timeout' | 'failed' }
export interface HostTools {
  /** `uname -s`: Darwin, Linux, … */
  system: string;
  arch?: string;
  /** macOS product version or /etc/os-release VERSION_ID. */
  osVersion?: string;
  /** /etc/os-release ID followed by ID_LIKE, lowercase. */
  distro: string[];
  /** /etc/os-release PRETTY_NAME. */
  distroName?: string;
  /** Package managers on the launch PATH (brew, port, apt-get, dnf, yum, zypper, pacman, apk, npm). */
  managers: string[];
  root: boolean;
  tmux: HostToolState;
  claude: HostToolState;
  /** Absent in a reply from before agy was probed. */
  agy?: HostToolState;
  /** Absent in a reply from before Codex CLI was probed. */
  codex?: HostToolState;
  /** The machine's time zone, read with the check on SSH machines only (absent for this computer). */
  timeZone?: HostTimeZone;
  /** Its login shell's lookup; absent when none ran (all CLIs set in Settings, the demo, tests). */
  shell?: HostShell;
}
/** What an SSH machine says its time zone is. The window takes the first name its own Intl knows, else the offset
 * (renderer/quota-time.ts machineZone). */
export interface HostTimeZone {
  /** IANA names, most trusted first: $TZ when set (alone: it overrides the files), else /etc/timezone, the link
   * /etc/localtime points at, and timedatectl (asked only without either file). */
  names: string[];
  /** `date +%z` at the check: "+0800", "-0330". */
  offset?: string;
}
/** A probe that ran (`tools`), or why it could not run: never read as a missing tool. */
export type HostCheck = { ok: true; tools: HostTools } | { ok: false; message: string };

/** What the machine lacks for the CLIs its folders use (tmux always). */
export function missingTools(tools: HostTools, agents: readonly HostAgent[] = ['claude']): HostTool[] {
  const needed: HostTool[] = ['tmux', ...CLI_KINDS.filter(kind => agents.includes(kind))];
  return needed.filter(tool => !tools[tool]?.path || !!tools[tool]?.problem);
}
const PROBLEM_TEXT: Record<HostToolProblem['reason'], MessageKey> = { missing: 'cliPaths.problemMissing', notFile: 'cliPaths.problemNotFile',
  notExecutable: 'cliPaths.problemNotExecutable', failed: 'cliPaths.problemFailed', timedOut: 'cliPaths.problemTimedOut', shadowed: 'cliPaths.problemShadowed' };
/** A problem in words ("--version failed: env: node: No such file or directory"). */
export function problemText(problem: HostToolProblem): string {
  return problem.reason === 'failed' && !problem.detail ? t('cliPaths.problemFailedBare') : t(PROBLEM_TEXT[problem.reason], { detail: problem.detail ?? '' });
}
/** "tmux", "Claude Code", or both joined for the current language. */
export function toolList(tools: readonly HostTool[]): string {
  const names = tools.map(toolName);
  return names.length === 2 ? t('hostTools.pair', { first: names[0], second: names[1] }) : joinList(names);
}

/** Message parameters naming a machine: `where` selects "this computer" when there is no SSH name. */
export const machineParams = (machine?: string) => ({ where: machine ? 'ssh' : 'local', machine: machine ?? '' });
/** The error a session operation fails with on a machine that lacks a tool it needs (`machine`: an SSH name, or none for this computer). */
export function missingToolsMessage(machine: string | undefined, missing: readonly HostTool[]): string {
  // Named after the CLI that is missing; Claude Code's words when it is (or only tmux is).
  const note = t('hostTools.missingNote', agentWords(missing.find(tool => tool !== 'tmux' && tool !== 'claude')));
  return t('hostTools.missingError', { ...machineParams(machine), tools: toolList(missing), note });
}
/** That error, in either language (a backend error may be worded before a language switch). */
export const isMissingToolsError = (message: string | undefined) =>
  !!message && CLI_KINDS.flatMap(kind => allTranslations('hostTools.missingNote', agentWords(kind))).some(note => message.includes(note));

/** "2.1.329" from "2.1.329 (Claude Code)"; undefined when there is no x.y.z. */
export function versionNumber(text: string | undefined): string | undefined {
  return /(?:^|[^\d.])(\d+\.\d+\.\d+)(?![\d.])/.exec(` ${text ?? ''}`)?.[1];
}
/** Negative, zero or positive as version a sorts before, with or after b. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [a, b].map(v => v.split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}
/** The Claude Code version when it is older than the oldest one tested. Never a reason to block. */
export function outdatedClaude(tools: HostTools): string | undefined {
  const version = tools.claude.path ? versionNumber(tools.claude.version) : undefined;
  return version && compareVersions(version, OLDEST_TESTED_CLAUDE) < 0 ? version : undefined;
}

/** Antigravity CLI other than the tested release: older (update it) or newer (Lectern may not know it yet). Never a block. */
export function agyVersionNotice(tools: HostTools): { version: string; newer: boolean } | undefined {
  const version = tools.agy?.path ? versionNumber(tools.agy.version) : undefined;
  const order = version ? compareVersions(version, TESTED_AGY) : 0;
  return version && order ? { version, newer: order > 0 } : undefined;
}

/** Codex CLI other than the tested release ("codex-cli 0.177.3"): older (update it) or newer. Never a block. */
export function codexVersionNotice(tools: HostTools): { version: string; newer: boolean } | undefined {
  const version = tools.codex?.path ? versionNumber(tools.codex.version) : undefined;
  const order = version ? compareVersions(version, TESTED_CODEX) : 0;
  return version && order ? { version, newer: order > 0 } : undefined;
}

/** One way to install a tool: what it is (a message key) and the command to copy. */
export interface InstallHint { label: MessageKey; params?: MessageParams; command: string }
/** Official commands (https://code.claude.com/docs/en/setup, https://brew.sh). */
export const CLAUDE_INSTALL = 'curl -fsSL https://claude.ai/install.sh | bash';
export const CLAUDE_UPDATE = 'claude update';
const HOMEBREW_INSTALL = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"';

/** A path as one POSIX shell word. */
export function shellWord(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'"'"'`)}'`;
}
/** ~/.local/bin is first on the PATH Lectern launches with (and the official installer's own directory). */
const linkHint = (label: MessageKey, path: string, name: string): InstallHint =>
  ({ label, params: { path }, command: `mkdir -p ~/.local/bin && ln -s ${shellWord(path)} ~/.local/bin/${name}` });

export type LinuxFamily = 'debian' | 'fedora' | 'suse' | 'arch' | 'alpine';
/** The distribution family from os-release ID and ID_LIKE, else from the package manager present. */
export function linuxFamily(tools: HostTools): LinuxFamily | undefined {
  for (const id of tools.distro) {
    if (['debian', 'ubuntu', 'linuxmint', 'pop', 'raspbian', 'kali', 'elementary', 'zorin', 'neon'].includes(id)) return 'debian';
    if (['fedora', 'rhel', 'centos', 'rocky', 'almalinux', 'ol', 'amzn', 'nobara'].includes(id)) return 'fedora';
    if (id === 'suse' || id === 'sles' || id.startsWith('opensuse')) return 'suse';
    if (['arch', 'manjaro', 'endeavouros', 'garuda'].includes(id)) return 'arch';
    if (id === 'alpine') return 'alpine';
  }
  const has = (manager: string) => tools.managers.includes(manager);
  return has('apt-get') ? 'debian' : has('dnf') || has('yum') ? 'fedora' : has('zypper') ? 'suse' : has('pacman') ? 'arch' : has('apk') ? 'alpine' : undefined;
}

/** Ways to get tmux onto the machine: macOS → Homebrew, Linux → its package manager. Empty when unknown. */
export function tmuxHints(tools: HostTools): InstallHint[] {
  const hints = tools.tmux.elsewhere?.length ? [linkHint('hostTools.linkIntoPath', tools.tmux.elsewhere[0], 'tmux')] : [];
  const sudo = tools.root ? '' : 'sudo ';
  if (tools.system === 'Darwin') {
    if (tools.managers.includes('brew')) hints.push({ label: 'hostTools.viaHomebrew', command: 'brew install tmux' });
    else if (tools.managers.includes('port')) hints.push({ label: 'hostTools.viaMacPorts', command: `${sudo}port install tmux` });
    else hints.push({ label: 'hostTools.installHomebrew', command: HOMEBREW_INSTALL }, { label: 'hostTools.viaHomebrew', command: 'brew install tmux' });
  } else if (tools.system === 'Linux') {
    const yum = !tools.managers.includes('dnf') && tools.managers.includes('yum'), family = linuxFamily(tools);
    const command = family && { debian: 'apt install tmux', fedora: `${yum ? 'yum' : 'dnf'} install tmux`, suse: 'zypper install tmux', arch: 'pacman -S tmux', alpine: 'apk add tmux' }[family];
    if (command) hints.push({ label: 'hostTools.viaManager', params: { manager: command.split(' ')[0] }, command: sudo + command });
  }
  return hints;
}

/** Ways to get Claude Code: the official installer first, then Homebrew or npm where present. */
export function claudeHints(tools: HostTools): InstallHint[] {
  const hints: InstallHint[] = [];
  if (tools.claude.ambiguous?.length) hints.push(linkHint('hostTools.pickNvm', tools.claude.ambiguous[0], 'claude'));
  else if (tools.claude.elsewhere?.length) hints.push(linkHint('hostTools.linkIntoPath', tools.claude.elsewhere[0], 'claude'));
  // The installer needs bash and curl, which Alpine lacks by default.
  if (tools.system === 'Linux' && linuxFamily(tools) === 'alpine') hints.push({ label: 'hostTools.alpineDeps', command: `${tools.root ? '' : 'sudo '}apk add bash curl` });
  hints.push({ label: 'hostTools.officialInstaller', command: CLAUDE_INSTALL });
  if (tools.system === 'Darwin' && tools.managers.includes('brew')) hints.push({ label: 'hostTools.viaHomebrew', command: 'brew install --cask claude-code' });
  if (tools.managers.includes('npm')) hints.push({ label: 'hostTools.viaNpm', command: 'npm install -g @anthropic-ai/claude-code@latest' });
  return hints;
}
/** Ways to get Codex CLI on the PATH Lectern uses: nvm's default version when nvm has several (which one Lectern
 * then runs, shellEnvironment), a link when it is elsewhere, and npm. */
export function codexHints(tools: HostTools): InstallHint[] {
  const hints: InstallHint[] = [], state = tools.codex;
  const version = state?.ambiguous?.[0]?.match(/\/versions\/node\/([^/]+)\/bin\/codex$/)?.[1];
  if (version) hints.push({ label: 'hostTools.nvmDefault', params: { cli: 'Codex CLI', version }, command: `nvm alias default ${shellWord(version)}` });
  else if (state?.elsewhere?.length) hints.push(linkHint('hostTools.linkIntoPath', state.elsewhere[0], 'codex'));
  hints.push({ label: 'codex.viaNpm', command: CODEX_INSTALL });
  return hints;
}
/** Antigravity CLI's official installer (https://antigravity.google/docs/getting-started). */
export const AGY_INSTALL = 'curl -fsSL https://antigravity.google/cli/install.sh | bash';
export const AGY_UPDATE = 'agy update';
/** Codex CLI from npm (https://github.com/openai/codex): the install and, for an older one, the update. */
export const CODEX_INSTALL = 'npm i -g @openai/codex';
export const CODEX_UPDATE = 'npm i -g @openai/codex@latest';
export function installHints(tools: HostTools, tool: HostTool): InstallHint[] {
  switch (tool) {
    case 'tmux': return tmuxHints(tools);
    case 'claude': return claudeHints(tools);
    case 'agy': return [{ label: 'hostTools.officialInstaller', command: AGY_INSTALL }];
    case 'codex': return codexHints(tools);
  }
}

/** "macOS 15.1 (arm64)", "Ubuntu 24.04 LTS (x86_64)", or the bare `uname -s`. */
export function systemLabel(tools: HostTools): string {
  const name = tools.system === 'Darwin' ? `macOS${tools.osVersion ? ` ${tools.osVersion}` : ''}` : tools.distroName || tools.system || '?';
  return tools.arch ? `${name} (${tools.arch})` : name;
}
