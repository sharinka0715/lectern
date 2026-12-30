// One command per machine that reports whether tmux and Claude Code can run there,
// their versions, and what the install hints need to know (system, distribution,
// package managers, root). It runs through Transport like every other command, so
// it sees exactly the PATH sessions are launched with (shellEnvironment: ~/.local/bin,
// Homebrew, a single nvm installation, …). Output is `key=value` lines between a
// header and `end`; anything else (an incomplete reply) is a failed check, never a
// missing tool.
import { quoteShell } from './transport';
import { PROBED_CLIS, type HostTool, type HostToolProblem, type HostTools, type HostToolState } from '../shared/host-tools';
import type { CliKind } from '../shared/cli-kinds';
import type { CliPaths } from '../shared/cli-paths';

const HEADER = 'lectern-host-probe 1';
/** Common install directories a non-login shell's PATH lacks; only reported, never used. */
const elsewhere = ['$HOME/bin', '$HOME/.npm-global/bin', '$HOME/.bun/bin', '$HOME/.volta/bin', '$HOME/.linuxbrew/bin',
  '/home/linuxbrew/.linuxbrew/bin', '/opt/local/bin', '/snap/bin', '/usr/local/sbin'];

/** The machine's time zone (`timeZone`; SSH machines only). $TZ, when set, is what `date` and sessions go by, so the files
 * are read only without it; timedatectl may wait on D-Bus, so it is asked (with a time limit) only when neither
 * /etc/timezone nor a linked /etc/localtime is there (Linux without them, e.g. a container with a copied file). */
const zoneScript = `if [ -n "\${TZ:-}" ]; then printf '%s=%s\\n' tz_env "$TZ"
else
 [ -r /etc/timezone ] && printf '%s=%s\\n' tz_file "$(head -n 1 /etc/timezone 2>/dev/null)"
 [ -L /etc/localtime ] && printf '%s=%s\\n' tz_link "$(readlink /etc/localtime 2>/dev/null)"
 if [ ! -r /etc/timezone ] && [ ! -L /etc/localtime ] && command -v timedatectl >/dev/null 2>&1; then
  if command -v timeout >/dev/null 2>&1; then lectern_tz=$(timeout 5 timedatectl show -p Timezone --value </dev/null 2>/dev/null | head -n 1)
  else lectern_tz=$(timedatectl show -p Timezone --value </dev/null 2>/dev/null | head -n 1); fi
  printf '%s=%s\\n' tz_timedatectl "$lectern_tz"
 fi
fi
printf '%s=%s\\n' tz_offset "$(date +%z 2>/dev/null)"
`;

/** Plain inline probe per tool (no shell functions or pipelines through functions: macOS bash 3.2
 * aborts with SIGABRT / double free after fork when running a function pipeline inside eval). */
function probeToolScript(name: string, executable: string, flag: string, verify: boolean): string {
  const exe = quoteShell(executable);
  const lines = [
    `lectern_path=$(command -v ${exe} 2>/dev/null) || lectern_path=`,
    `case "$lectern_path" in (/*) ;; (*) lectern_path= ;; esac`,
    `printf '%s=%s\\n' ${quoteShell(`${name}.path`)} "$lectern_path"`,
  ];
  if (flag && verify) {
    lines.push(
      `if [ -n "$lectern_path" ]; then`,
      ` lectern_err=$(mktemp "\${TMPDIR:-/tmp}/lectern-probe.XXXXXX" 2>/dev/null) || lectern_err=/dev/null`,
      ` lectern_status=0`,
      ` if [ -n "$lectern_timeout" ]; then lectern_v=$(timeout 10 "$lectern_path" ${quoteShell(flag)} </dev/null 2>"$lectern_err") || lectern_status=$?`,
      ` else lectern_v=$("$lectern_path" ${quoteShell(flag)} </dev/null 2>"$lectern_err") || lectern_status=$?; fi`,
      ` printf '%s=%s\\n' ${quoteShell(`${name}.version`)} "$(printf '%s\\n' "$lectern_v" | head -n 1)"`,
      ` if [ "$lectern_status" -ne 0 ]; then`,
      `  printf '%s=%s\\n' ${quoteShell(`${name}.status`)} "$lectern_status"`,
      `  [ "$lectern_err" = /dev/null ] || printf '%s=%s\\n' ${quoteShell(`${name}.error`)} "$(grep -v '^[[:space:]]*$' "$lectern_err" | tail -n 1 | cut -c 1-300)"`,
      ` fi`,
      ` [ "$lectern_err" = /dev/null ] || rm -f "$lectern_err"`,
      `fi`,
    );
  } else if (flag) {
    lines.push(
      `if [ -n "$lectern_path" ]; then`,
      ` if [ -n "$lectern_timeout" ]; then lectern_v=$(timeout 10 "$lectern_path" ${quoteShell(flag)} </dev/null 2>/dev/null | head -n 1)`,
      ` else lectern_v=$("$lectern_path" ${quoteShell(flag)} </dev/null 2>/dev/null | head -n 1); fi`,
      ` printf '%s=%s\\n' ${quoteShell(`${name}.version`)} "$lectern_v"`,
      `fi`,
    );
  }
  lines.push(
    `if [ -z "$lectern_path" ]; then`,
    ` for lectern_dir in ${elsewhere.map(dir => `"${dir}"`).join(' ')}; do`,
    `  [ -f "$lectern_dir/"${exe} ] && [ -x "$lectern_dir/"${exe} ] && printf '%s=%s\\n' ${quoteShell(`${name}.elsewhere`)} "$lectern_dir/"${exe}`,
    ` done`,
    `fi`,
  );
  return lines.join('\n');
}

/** The probe script. `claude`, `agy`: the executables sessions launch (a test double may stand in), each CLI's own
 * name by default; `version: false` skips running them (a double may not understand --version); `timeZone` also reads
 * the machine's time zone (an SSH machine's: this computer's own is the window's). `configured`: the paths set in
 * Settings → CLI locations, each checked to be an executable file (and the one its name leads to); `verify`: CLIs
 * whose directory Lectern put on the PATH itself (those and the login shell's finds), whose `--version` must succeed. */
function configuredToolScript(name: string, path: string): string {
  const target = quoteShell(path);
  return `printf '%s=%s\\n' ${quoteShell(`${name}.configured`)} ${target}
if [ ! -e ${target} ]; then printf '%s=%s\\n' ${quoteShell(`${name}.state`)} missing
elif [ ! -f ${target} ]; then printf '%s=%s\\n' ${quoteShell(`${name}.state`)} notFile
elif [ ! -x ${target} ]; then printf '%s=%s\\n' ${quoteShell(`${name}.state`)} notExecutable
fi`;
}

export function hostProbeScript({ version = true, timeZone = false, configured = {}, verify = [], ...commands }: Partial<Record<CliKind, string>> & {
  version?: boolean; timeZone?: boolean; configured?: CliPaths; verify?: readonly CliKind[];
} = {}): string {
  // Every value is one line already (command -v, uname, head -n 1), so no extra process per field.
  // Keep the whole script free of shell functions for macOS bash 3.2 (see probeToolScript).
  return `lectern_timeout=; command -v timeout >/dev/null 2>&1 && lectern_timeout=1
printf '%s\\n' ${quoteShell(HEADER)}
printf '%s=%s\\n' system "$(uname -s 2>/dev/null)"
printf '%s=%s\\n' arch "$(uname -m 2>/dev/null)"
printf '%s=%s\\n' uid "$(id -u 2>/dev/null)"
[ "$(uname -s 2>/dev/null)" = Darwin ] && printf '%s=%s\\n' os_version "$(sw_vers -productVersion 2>/dev/null)"
if [ -r /etc/os-release ]; then
 for lectern_key in ID ID_LIKE PRETTY_NAME VERSION_ID; do printf '%s=%s\\n' "os_$lectern_key" "$(sed -n "s/^$lectern_key=//p" /etc/os-release 2>/dev/null | head -n 1)"; done
fi
for lectern_manager in brew port apt-get dnf yum zypper pacman apk npm; do
 command -v "$lectern_manager" >/dev/null 2>&1 && printf '%s=%s\\n' manager "$lectern_manager"
done
${probeToolScript('tmux', 'tmux', '-V', false)}
${PROBED_CLIS.flatMap(kind => configured[kind] ? [configuredToolScript(kind, configured[kind]!)] : []).join('\n')}
${PROBED_CLIS.map(kind => probeToolScript(kind, commands[kind] ?? kind, version ? '--version' : '', version && verify.includes(kind))).join('\n')}
${(['claude', 'codex'] as const).map(kind => `if [ -z "$(command -v ${quoteShell(commands[kind] ?? kind)} 2>/dev/null)" ]; then
 lectern_nvm_seen=0
 for lectern_cli in "\${NVM_DIR:-$HOME/.nvm}"/versions/node/*/bin/${kind}; do [ -x "$lectern_cli" ] && lectern_nvm_seen=$((lectern_nvm_seen + 1)); done
 [ "$lectern_nvm_seen" -lt 2 ] || for lectern_cli in "\${NVM_DIR:-$HOME/.nvm}"/versions/node/*/bin/${kind}; do [ -x "$lectern_cli" ] && printf '%s=%s\\n' ${kind}.ambiguous "$lectern_cli"; done
fi
`).join('')}${timeZone ? zoneScript : ''}printf 'end\\n'
`;
}

/** The IANA name in what the machine gave for its zone: $TZ (":Asia/Tokyo", or a zoneinfo path), /etc/timezone, or
 * where /etc/localtime links ("/usr/share/zoneinfo/Asia/Shanghai", "../usr/share/zoneinfo/posix/Europe/Berlin",
 * macOS "/var/db/timezone/zoneinfo/America/New_York"). Undefined for a file elsewhere or anything not shaped like a name
 * (a POSIX rule such as "CST-8" is name-shaped: the window's Intl turns it down and uses the offset). */
export function zoneName(raw: string | undefined): string | undefined {
  let name = raw?.trim().replace(/^:/, '');
  if (!name) return undefined;
  const at = name.lastIndexOf('zoneinfo/');
  if (at >= 0) name = name.slice(at + 'zoneinfo/'.length).replace(/^(?:posix|right)\//, '');
  else if (/^[./]/.test(name)) return undefined;
  return /^[A-Za-z][\w+-]*(?:\/[\w+-]+)*$/.test(name) ? name : undefined;
}

/** The probe's reply, or an Error when it is not a complete reply. */
export function parseHostProbe(output: string): HostTools {
  const lines = output.split('\n').map(line => line.replace(/\r$/, ''));
  const start = lines.indexOf(HEADER), end = lines.indexOf('end', start + 1);
  if (start < 0 || end < 0) throw new Error('The host check returned an incomplete reply');
  const values = new Map<string, string[]>();
  for (const line of lines.slice(start + 1, end)) {
    const at = line.indexOf('=');
    if (at <= 0) continue;
    const key = line.slice(0, at), value = line.slice(at + 1).trim();
    if (value) values.set(key, [...values.get(key) ?? [], value]);
  }
  const one = (key: string) => values.get(key)?.[0];
  // os-release values may be quoted.
  const unquote = (value?: string) => value?.replace(/^(["'])(.*)\1$/, '$2');
  const tool = (name: HostTool): HostToolState => {
    const path = one(`${name}.path`), configured = one(`${name}.configured`), problem = toolProblem(name, path, configured);
    return { ...(path?.startsWith('/') && { path }), ...(path && one(`${name}.version`) && { version: one(`${name}.version`) }),
      ...(!path && values.has(`${name}.elsewhere`) && { elsewhere: values.get(`${name}.elsewhere`) }),
      ...(!path && values.has(`${name}.ambiguous`) && { ambiguous: values.get(`${name}.ambiguous`) }),
      ...(configured && { configured }), ...(problem && { problem }) };
  };
  // A path set in Settings that is no executable file, or is not the one the name leads to; a CLI whose --version
  // failed (status 124: `timeout` stopped it).
  const toolProblem = (name: HostTool, path: string | undefined, configured: string | undefined): HostToolProblem | undefined => {
    const state = one(`${name}.state`), status = one(`${name}.status`), error = one(`${name}.error`)?.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
    if (configured && (state === 'missing' || state === 'notFile' || state === 'notExecutable')) return { reason: state };
    if (configured && path && path !== configured) return { reason: 'shadowed', detail: path };
    if (path && status) return status === '124' ? { reason: 'timedOut' } : { reason: 'failed', ...(error && { detail: error }) };
    return undefined;
  };
  const distro = [unquote(one('os_ID')), ...(unquote(one('os_ID_LIKE'))?.split(/\s+/) ?? [])]
    .filter((id): id is string => !!id).map(id => id.toLowerCase());
  const osVersion = one('os_version') ?? unquote(one('os_VERSION_ID')), distroName = unquote(one('os_PRETTY_NAME'));
  const zoneNames = [...new Set(['tz_env', 'tz_file', 'tz_link', 'tz_timedatectl'].flatMap(key => zoneName(one(key)) ?? []))];
  const zoneOffset = /^[+-]\d{4}$/.test(one('tz_offset') ?? '') ? one('tz_offset') : undefined;
  return {
    system: one('system') ?? '', ...(one('arch') && { arch: one('arch') }), ...(osVersion && { osVersion }),
    distro, ...(distroName && { distroName }), managers: values.get('manager') ?? [], root: one('uid') === '0',
    tmux: tool('tmux'), claude: tool('claude'),
    ...Object.fromEntries(PROBED_CLIS.filter(kind => kind !== 'claude').map(kind => [kind, tool(kind)])),
    ...(zoneNames.length > 0 || !!zoneOffset) && { timeZone: { names: zoneNames, ...zoneOffset && { offset: zoneOffset } } },
  };
}

/** A session operation refused because the machine lacks a tool it needs (see missingToolsMessage). */
export class HostToolsError extends Error {
  constructor(message: string, readonly missing: HostTool[]) { super(message); this.name = 'HostToolsError'; }
}
