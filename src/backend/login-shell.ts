// Where the user's own terminal finds each CLI. Lectern's commands run in a plain `sh` that reads no shell profile
// (transport.ts shellEnvironment), so a CLI that ~/.zshrc or ~/.bashrc puts on the PATH (nvm, fnm, a custom bin) is out
// of reach there. With each host check the machine's login shell runs as a new terminal does (interactive and login:
// `-i -l -c`, from the PATH a fresh login starts with) and execs a /bin/sh that says where each CLI's name leads on the
// PATH the profile built. Only absolute paths count: an alias or function in the user's shell never reaches /bin/sh.
// What the shell prints itself (greetings, errors, prompts) is skipped: the report sits between two random marker
// lines. Its input is /dev/null, it has no terminal (setsid where there is one) and 10 seconds: a profile that hangs
// or replaces the shell (`exec tmux`) is stopped with what it started, and then nothing is found (which alone never
// makes a tool missing). csh, tcsh and other shells are not run.
import { posix } from 'node:path';
import { quoteShell } from './transport';
import { PROBED_CLIS } from '../shared/host-tools';
import type { CliKind } from '../shared/cli-kinds';
import { cliPathProblem, type CliPaths } from '../shared/cli-paths';

/** Shells whose `-i -l -c` is an interactive login shell running one command (csh and tcsh take -l only alone). */
export const LOGIN_SHELLS = ['bash', 'zsh', 'ksh', 'ksh93', 'mksh', 'oksh', 'sh', 'dash', 'ash', 'yash', 'fish'] as const;
/** The PATH a fresh login starts from (sshd's default; macOS's path_helper puts /etc/paths first anyway). */
const LOGIN_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';
/** Always on the PATH Lectern uses: a CLI found here needs no directory of its own (prepending one would reorder
 * every other tool, tmux included). */
const SYSTEM_DIRECTORIES = new Set(['/usr/bin', '/bin', '/usr/sbin', '/sbin']);

export interface LoginShellLookup {
  /** The login shell, when the machine names one ($SHELL, else the user's record). */
  shell?: string;
  /** ran: it reported (perhaps nothing found); unsupported: a shell Lectern does not run; none: no login shell;
   * timeout: no report in time; failed: it ended without a whole report. */
  state: 'ran' | 'unsupported' | 'none' | 'timeout' | 'failed';
  /** Where each CLI's name leads there (fnm's per-shell directories resolved to the installation's). */
  paths: CliPaths;
  /** Each found CLI's place on that PATH (its directory's index), to keep their directories in the same order. */
  ranks: Partial<Record<CliKind, number>>;
}

/** What /bin/sh runs under the login shell's environment. It has no ' and no \ (the same inside a POSIX shell's and
 * fish's single quotes) and no ! (history expansion); its newlines are literal. A path in fnm's per-shell directory
 * (fnm_multishells, a link made for that one shell) is also given with the directory resolved. */
function report(marker: string): string {
  return `echo
echo ${marker}
printf "path=%s
" "$PATH"
for lectern_c in ${PROBED_CLIS.join(' ')}; do
 lectern_p=$(command -v "$lectern_c" 2>/dev/null) || lectern_p=
 case "$lectern_p" in (/*) ;; (*) continue ;; esac
 printf "%s=%s
" "$lectern_c" "$lectern_p"
 case "$lectern_p" in (*/fnm_multishells/*) lectern_d=$(cd -P "\${lectern_p%/*}" 2>/dev/null && pwd -P) && printf "%s.real=%s/%s
" "$lectern_c" "$lectern_d" "$lectern_c" ;; esac
done
echo ${marker}-end
`;
}

/** The command that asks the machine's login shell (see the top of this file); `marker` is fresh for each run. */
export function loginShellScript(marker: string, timeoutSeconds = 10): string {
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(marker)) throw new Error('Invalid marker');
  const text = report(marker);
  if (/['\\!]/.test(text)) throw new Error('The login shell report must read the same in every shell');
  // Killed when late: the shell and everything under it (ps lists parents on Linux and macOS alike).
  const tree = `ps -A -o pid= -o ppid= 2>/dev/null | awk -v root="$lectern_login" '{ up[$1] = $2 } END { keep[root] = 1; more = 1; while (more) { more = 0; for (p in up) if (!(p in keep) && (up[p] in keep)) { keep[p] = 1; more = 1 } } for (p in keep) print p }'`;
  return `lectern_shell=\${SHELL:-}
case "$lectern_shell" in (/*) ;; (*) lectern_shell= ;; esac
if [ -z "$lectern_shell" ]; then
 lectern_user=$(id -un 2>/dev/null)
 if [ "$(uname -s 2>/dev/null)" = Darwin ]; then lectern_shell=$(dscl . -read "/Users/$lectern_user" UserShell 2>/dev/null | sed -n 's/^UserShell:[[:space:]]*//p' | head -n 1)
 elif command -v getent >/dev/null 2>&1; then lectern_shell=$(getent passwd "$lectern_user" 2>/dev/null | head -n 1 | cut -d: -f7)
 else lectern_shell=$(awk -F: -v u="$lectern_user" '$1 == u { print $7; exit }' /etc/passwd 2>/dev/null)
 fi
fi
printf 'lectern-shell=%s\\n' "$lectern_shell"
lectern_shell_run() {
 case "$lectern_shell" in (/*) ;; (*) echo lectern-state=none; return 0 ;; esac
 [ -f "$lectern_shell" ] && [ -x "$lectern_shell" ] || { echo lectern-state=none; return 0; }
 case "\${lectern_shell##*/}" in (${LOGIN_SHELLS.join('|')}) ;; (*) echo lectern-state=unsupported; return 0 ;; esac
 lectern_dir=$(mktemp -d "\${TMPDIR:-/tmp}/lectern-shell.XXXXXX" 2>/dev/null) || { echo lectern-state=failed; return 0; }
 lectern_detach=$(command -v setsid 2>/dev/null) || lectern_detach=
 PATH=${LOGIN_PATH} $lectern_detach "$lectern_shell" -i -l -c ${quoteShell(`exec /bin/sh -c '${text}'`)} </dev/null >"$lectern_dir/out" 2>/dev/null &
 lectern_login=$!
 ( trap 'kill "$lectern_sleep" 2>/dev/null; exit 0' TERM
  sleep ${timeoutSeconds} & lectern_sleep=$!
  wait "$lectern_sleep"
  : > "$lectern_dir/late"
  lectern_tree=$(${tree})
  kill -KILL $lectern_tree "$lectern_login" 2>/dev/null ) </dev/null >/dev/null 2>&1 &
 lectern_guard=$!
 wait "$lectern_login"
 kill "$lectern_guard" 2>/dev/null; wait "$lectern_guard" 2>/dev/null
 if [ -e "$lectern_dir/late" ]; then echo lectern-state=timeout
 else echo lectern-state=ran; awk -v m=${marker} '$0 == m { on = 1 } on { print; if (++n > 64 || $0 == m "-end") exit }' "$lectern_dir/out"
 fi
 rm -rf "$lectern_dir"
 return 0
}
lectern_shell_run
`;
}

/** The lookup's reply. Only lines between the markers count, and of them only an absolute path named as the CLI. */
export function parseLoginShell(output: string, marker: string): LoginShellLookup {
  const lines = output.split('\n').map(line => line.replace(/\r$/, ''));
  // Lectern's own two lines come first, before anything the login shell printed.
  const field = (key: string) => lines.find(line => line.startsWith(`${key}=`))?.slice(key.length + 1);
  const shell = field('lectern-shell') || undefined, state = field('lectern-state');
  const nothing = (state: LoginShellLookup['state']): LoginShellLookup => ({ ...(shell && { shell }), state, paths: {}, ranks: {} });
  if (state !== 'ran') return nothing(state === 'unsupported' || state === 'none' || state === 'timeout' ? state : 'failed');
  const start = lines.indexOf(marker), end = lines.indexOf(`${marker}-end`, start + 1);
  if (start < 0 || end < 0) return nothing('failed');
  const values = new Map<string, string>();
  for (const line of lines.slice(start + 1, end)) {
    const at = line.indexOf('=');
    if (at > 0 && !values.has(line.slice(0, at))) values.set(line.slice(0, at), line.slice(at + 1));
  }
  const order = (values.get('path') ?? '').split(':');
  const paths: CliPaths = {}, ranks: LoginShellLookup['ranks'] = {};
  for (const kind of PROBED_CLIS) {
    const found = values.get(kind), real = values.get(`${kind}.real`);
    if (!found || cliPathProblem(kind, found)) continue;
    paths[kind] = found.includes('/fnm_multishells/') && real && !cliPathProblem(kind, real) ? real : found;
    const rank = order.indexOf(posix.dirname(found));
    ranks[kind] = rank < 0 ? order.length : rank;
  }
  return { ...(shell && { shell }), state: 'ran', paths, ranks };
}

/** The directories Lectern puts first on a machine's PATH: those of the paths set in Settings (in CLI order), then
 * those of the CLIs the login shell found that are not set there, in that shell's PATH order (so each name leads where
 * it does in a terminal). A system directory is already on every PATH and is not added for a found CLI. */
export function searchDirectories(configured: CliPaths, lookup?: LoginShellLookup): string[] {
  const directories: string[] = [];
  const add = (path: string) => { const directory = posix.dirname(path); if (!directories.includes(directory)) directories.push(directory); };
  for (const kind of PROBED_CLIS) { const path = configured[kind]; if (path && !cliPathProblem(kind, path)) add(path); }
  const found = PROBED_CLIS.filter(kind => !configured[kind] && lookup?.paths[kind]).sort((a, b) => (lookup!.ranks[a] ?? 0) - (lookup!.ranks[b] ?? 0));
  for (const kind of found) {
    const path = lookup!.paths[kind]!;
    if (!SYSTEM_DIRECTORIES.has(posix.dirname(path).replace(/(.)\/+$/, '$1'))) add(path);
  }
  return directories;
}
