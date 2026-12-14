/**
 * A Codex CLI conversation's own settings file (Lectern's "custom settings file"; Claude Code's and Antigravity CLI's
 * are JSON, backend/conversation-settings.ts): a TOML file of config.toml's keys on the target, layered over config.toml
 * as Codex's own profile (`--profile <name>` reads `$CODEX_HOME/<name>.config.toml`, config/src/loader/mod.rs; research/
 * config-models.md §2.2). Sandbox-probed with Codex 0.177.3 (scratch/codex/impl/settings-probe/):
 *
 * - A profile is the only file layer Codex takes: `-c key=value` accepts only a frozen list of older keys (newer ones
 *   are refused), puts every value (tokens, headers) on the command line, and resolves relative paths against the
 *   folder. A profile takes any key and stays a file.
 * - The profile file must be in CODEX_HOME. Lectern copies the chosen file into its own private folder (0700, the one
 *   Claude Code's private settings use) and links `$CODEX_HOME/lectern-<uuid>.config.toml` to the copy (`ln -s`: never
 *   over an existing file, so no profile of the user's is touched). Codex reads the profile again for each new thread
 *   (/new, /clear, /fork) and writes its own saves there (`/model` + Enter's defaults, `tui.screen_reader_detection_done`
 *   at once): the link stays while that Codex runs, the writes land in the copy, and the chosen file and config.toml are
 *   left as they were. A link removed while Codex ran made it start /new without the file's keys, and its next save
 *   wrote a new file into CODEX_HOME.
 * - The pane's shell notes Codex's pid next to the copy and starts a small watcher that removes the link and the copy
 *   once that process is gone; each staging also sweeps Lectern's links whose Codex is gone (or whose copy is: /tmp
 *   cleared at boot). A file that is already a profile in CODEX_HOME (`<name>.config.toml` there) is used by its name.
 * - The check: `codex --strict-config --no-daemon --profile <name> -c tui.status_line=…` with stdin not a terminal.
 *   Codex loads the whole configuration first (every layer, unknown keys refused with file:line:column), then stops
 *   at "stdin is not a terminal": no turn, no request, about 50 ms (also signed in with ChatGPT).
 * - Lectern's `-c tui.status_line=…` is a session flag, above the profile: the file's other `tui` keys stay, its status
 *   line gives way (Lectern reads its items, status-line.ts); the launch warning says so (codexStatusLineOverrides).
 */
import { SETTINGS_LIMIT, settingsOverrides, settingsPathExpression } from '../backend/conversation-settings';
import { quoteShell as q } from '../backend/transport';
import type { SettingsOverrideSource, SettingsValidationIssue } from '../shared/conversation-settings';
import { t, type MessageKey } from '../shared/i18n';
import { SHELL_ALIVE } from '../shared/shell-alive';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Codex's own rule for a profile's name (protocol/src/config_types.rs ProfileV2Name). */
export const CODEX_PROFILE_NAME = /^[A-Za-z0-9_-]{1,64}$/;
/** The profile a conversation's file runs as: `lectern-<uuid>`. */
export const codexProfileName = (id: string) => {
  if (!UUID.test(id)) throw new Error('Invalid settings file ID');
  return `lectern-${id.toLowerCase()}`;
};
/** Codex's home on the target, and Lectern's private folder there (backend/conversation-settings.ts writePrivateSettings). */
const HOME = 'home=${CODEX_HOME:-$HOME/.codex}';
const PRIVATE = `root=\${TMPDIR:-/tmp}
case $root in (/*) ;; (*) root=/tmp ;; esac
pdir=\${root%/}/lectern-settings-$(id -u)`;
/** A file's state as one letter: o (a readable regular file within the limit), m (missing), f (not a regular file),
 * r (unreadable), s (too big). */
const FILE_STATE = `lectern_state() {
  if [ ! -e "$1" ]; then
    d=\${1%/*}
    while [ -n "$d" ] && [ ! -e "$d" ]; do d=\${d%/*}; done
    if [ -d "\${d:-/}" ] && [ ! -x "\${d:-/}" ]; then printf r; else printf m; fi
  elif [ ! -f "$1" ]; then printf f
  elif [ ! -r "$1" ]; then printf r
  elif [ "$(wc -c < "$1" | tr -d '[:space:]')" -gt ${SETTINGS_LIMIT} ]; then printf s
  else printf o; fi
}`;

/**
 * A TOML file's `tui.status_line`, its value as written (an array may span lines; strings, comments and brackets in
 * them are told apart): `[tui]`'s `status_line`, or a top-level dotted `tui.status_line`. Nothing else of the file
 * leaves the machine (it may hold a provider's token or headers, models.ts CODEX_CONFIG_AWK). Prints the value
 * (≤ 4096 bytes) or nothing.
 */
export const CODEX_STATUS_LINE_AWK = String.raw`function scan(s,   i, n, c) {
  n = length(s)
  for (i = 1; i <= n; i++) {
    c = substr(s, i, 1)
    if (quote == "\"") { if (c == "\\") { value = value c substr(s, i + 1, 1); i++; continue } if (c == "\"") quote = "" }
    else if (quote == "'") { if (c == "'") quote = "" }
    else if (c == "#") break
    else if (c == "\"" || c == "'") quote = c
    else if (c == "[") depth++
    else if (c == "]") depth--
    value = value c
    if (depth == 0 && quote == "") return 1
  }
  value = value " "
  return 0
}
BEGIN { table = ""; open = 0 }
open { if (scan($0)) { print substr(value, 1, 4096); exit } next }
/^[ \t]*\[/ { line = $0; sub(/^[ \t]*/, "", line); sub(/\][ \t]*#.*$/, "]", line); gsub(/[ \t"']/, "", line); table = line ~ /^\[\[/ ? "?" : line; next }
{
  if (!match($0, /^[ \t]*[A-Za-z0-9_."' \t-]+=/)) next
  key = substr($0, RSTART, RLENGTH - 1); rest = substr($0, RSTART + RLENGTH)
  gsub(/[ \t"']/, "", key)
  if (!((table == "" && key == "tui.status_line") || (table == "[tui]" && key == "status_line"))) next
  sub(/^[ \t]*/, "", rest)
  if (substr(rest, 1, 1) != "[") { sub(/[ \t]*#.*$/, "", rest); print substr(rest, 1, 4096); exit }
  value = ""; quote = ""; depth = 0
  if (scan(rest)) { print substr(value, 1, 4096); exit }
  open = 1
}`;
/** The items of a `status_line` value as written (CODEX_STATUS_LINE_AWK): an array of strings, else the value itself. */
export function statusLineValue(raw: string): string[] | string {
  const text = raw.trim();
  if (!text.startsWith('[')) return text;
  const items: string[] = [];
  for (const match of text.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/gu)) {
    if (match[2] !== undefined) { items.push(match[2]); continue; }
    try { items.push(JSON.parse(`"${match[1]}"`) as string); } catch { items.push(match[1]); }
  }
  return items;
}

/** One target command: the chosen file's state (FILE_STATE, `-` for none), CODEX_HOME, and the `tui.status_line` the file
 * and (`user`) config.toml give, NUL-separated (codexInspection). */
export function codexInspectScript(file: string | null, user: boolean): string {
  const line = (path: string) => `LC_ALL=C awk ${q(CODEX_STATUS_LINE_AWK)} ${path} 2>/dev/null`;
  return `${HOME}
${FILE_STATE}
${file ? `p=${settingsPathExpression(file)}\ns=$(lectern_state "$p")` : 's=-'}
printf '%s\\0%s\\0' "$s" "$home"
if [ "$s" = o ]; then ${line('"$p"')}; fi
printf '\\0'
${user ? `if [ -f "$home/config.toml" ]; then ${line('"$home/config.toml"')}; fi` : ':'}
printf '\\0'`;
}
const STATE_ERRORS: Record<string, MessageKey> = {
  m: 'conversationSettings.missing', f: 'conversationSettings.regular', r: 'conversationSettings.unreadable', s: 'conversationSettings.size',
  home: 'codexSettings.home', stage: 'codexSettings.stage', link: 'codexSettings.link',
};
/** What Lectern gives Codex in place of a file's or config.toml's keys: its status line (`-c tui.status_line=…`). */
const lecternKeys = (items: readonly string[]) => ({ tui: { status_line: [...items] } });
/** The file's problem (its state), and the status lines Lectern's replaces in it and in config.toml (`file`: as the
 * user typed it; `items`: Lectern's status line). */
export function codexInspection(output: string, file: string | null, items: readonly string[]): { error?: string; overrides: SettingsOverrideSource[] } {
  const [state = '', home = '', custom = '', user = ''] = output.split('\0');
  if (file && state !== 'o') return { error: t(STATE_ERRORS[state] ?? 'conversationSettings.unreadable'), overrides: [] };
  const sources = [
    ...user.trim() ? [{ file: `${home.replace(/\/+$/u, '')}/config.toml`, settings: { tui: { status_line: statusLineValue(user) } } }] : [],
    ...file && custom.trim() ? [{ file, settings: { tui: { status_line: statusLineValue(custom) } } }] : [],
  ];
  return { overrides: settingsOverrides(sources, lecternKeys(items)) };
}

/** `lectern_stage <file> <uuid>` (after HOME, PRIVATE, FILE_STATE): the chosen file as a profile Codex can read. Prints
 * `p:<name>` for a profile of CODEX_HOME's own, `l:<name>\n<link>\n<copy>` for Lectern's copy linked into CODEX_HOME,
 * or `e:<what>` (a FILE_STATE letter, `home`, `stage`, `link`). Sweeps Lectern's links whose Codex is gone first. */
const STAGE = `${SHELL_ALIVE}
lectern_stage() {
  p=$1 id=$2
  s=$(lectern_state "$p")
  [ "$s" = o ] || { printf 'e:%s' "$s"; return 1; }
  b=\${p##*/}; n=\${b%.config.toml}
  if [ "$n" != "$b" ] && printf '%s\\n' "$n" | grep -Eq '^[A-Za-z0-9_-]{1,64}$'; then
    d=$(cd -P "\${p%/*}" 2>/dev/null && pwd) h=$(cd -P "$home" 2>/dev/null && pwd)
    if [ -n "$d" ] && [ "$d" = "$h" ]; then printf 'p:%s' "$n"; return 0; fi
  fi
  [ -d "$home" ] && [ -w "$home" ] || { printf 'e:home'; return 1; }
  (umask 077; mkdir "$pdir" 2>/dev/null) || :
  [ -d "$pdir" ] && [ -O "$pdir" ] && [ ! -L "$pdir" ] && chmod 700 "$pdir" || { printf 'e:stage'; return 1; }
  for x in "$home"/lectern-*.config.toml; do
    [ -L "$x" ] || continue
    y=$(readlink "$x") || continue
    case $y in ("$pdir"/codex-*.config.toml) ;; (*) continue ;; esac
    if [ ! -f "$y" ]; then rm -f "$x"
    elif [ -f "$y.pid" ]; then lectern_alive "$(cat "$y.pid" 2>/dev/null)" || rm -f "$x" "$y" "$y.pid"
    elif [ -n "$(find "$y" -mmin +1440 2>/dev/null)" ]; then rm -f "$x" "$y"; fi
  done
  for y in "$pdir"/codex-*.config.toml; do
    [ -f "$y" ] || continue
    if [ -f "$y.pid" ] && lectern_alive "$(cat "$y.pid" 2>/dev/null)"; then continue; fi
    x=\${y##*/codex-}
    [ -L "$home/lectern-$x" ] || [ -z "$(find "$y" -mmin +60 2>/dev/null)" ] || rm -f "$y" "$y.pid"
  done
  c=$pdir/codex-$id.config.toml l=$home/lectern-$id.config.toml
  t=$(cd -P "$pdir" && umask 077 && mktemp .codex.XXXXXX) || { printf 'e:stage'; return 1; }
  t=$pdir/$t
  if ! head -c ${SETTINGS_LIMIT + 1} < "$p" > "$t" || [ "$(wc -c < "$t" | tr -d '[:space:]')" -gt ${SETTINGS_LIMIT} ] || ! chmod 600 "$t" || ! mv -f "$t" "$c"; then
    rm -f "$t"; printf 'e:stage'; return 1
  fi
  ln -s "$c" "$l" 2>/dev/null || { rm -f "$c"; printf 'e:link'; return 1; }
  printf 'l:lectern-%s\\n%s\\n%s' "$id" "$l" "$c"
}`;

/** The profile a launch runs with: a profile of CODEX_HOME's own (`name` only), or Lectern's copy and its link. */
export interface CodexProfile { name: string; link?: string; copy?: string }
/** One target command: `file` (as the user typed it) staged as the profile `lectern-<id>` (STAGE). */
export function codexStageScript(file: string, id: string): string {
  codexProfileName(id);
  return `${HOME}\n${PRIVATE}\n${FILE_STATE}\n${STAGE}\nlectern_stage ${settingsPathExpression(file)} ${q(id.toLowerCase())} || :`;
}
const PLAIN_PATH = /^\/[^\0-\x1f\x7f]*$/u;
/** What codexStageScript printed; a problem throws its words. */
export function parseCodexStage(output: string, id: string): CodexProfile {
  const [head = '', link = '', copy = ''] = output.split('\n'), name = codexProfileName(id);
  if (head.startsWith('p:') && CODEX_PROFILE_NAME.test(head.slice(2))) return { name: head.slice(2) };
  if (head === `l:${name}` && PLAIN_PATH.test(link) && link.endsWith(`/${name}.config.toml`) && PLAIN_PATH.test(copy)
    && copy.endsWith(`/codex-${id.toLowerCase()}.config.toml`)) return { name, link, copy };
  throw new Error(t(STATE_ERRORS[head.startsWith('e:') ? head.slice(2) : ''] ?? 'codexSettings.stage'));
}
/** Lectern's copy and link removed (a launch that did not start or failed to, a check), unless the Codex its pid names
 * still runs (its watcher removes them then). A profile of the user's own stays. */
export function codexUnstageScript(profile: CodexProfile): string {
  if (!profile.link || !profile.copy) return ':';
  const pid = q(`${profile.copy}.pid`);
  return `${SHELL_ALIVE}
if [ -f ${pid} ] && lectern_alive "$(cat ${pid} 2>/dev/null)"; then :; else rm -f ${q(profile.link)} ${q(profile.copy)} ${pid} 2>/dev/null; fi; :`;
}
/**
 * The pane's shell before `exec codex`, for Lectern's copy: the link must be in the CODEX_HOME Codex will read (the
 * pane's environment is tmux's, not the command's that staged it), Codex's pid (the shell's, which exec keeps) is
 * written next to the copy for later sweeps, and a watcher removes link and copy once that process is gone. It
 * ignores the hang-up a closing pane sends; its output goes nowhere.
 */
export function codexProfileWatch(profile: CodexProfile, missing: string): string {
  if (!profile.link || !profile.copy) return '';
  const link = q(profile.link), copy = q(profile.copy), pid = q(`${profile.copy}.pid`);
  return `[ -L "\${CODEX_HOME:-$HOME/.codex}/${profile.name}.config.toml" ] || { printf '%s\\n' ${q(missing)} >&2; sleep 3; exit 1; }
printf '%s\\n' "$$" > ${pid}
${SHELL_ALIVE}
( trap '' HUP INT TERM; while lectern_alive $$; do sleep 3; done; rm -f ${link} ${copy} ${pid} ) </dev/null >/dev/null 2>&1 &
`;
}

/**
 * One target command: the file staged as for a launch, Codex's own check of the whole configuration with it (see the
 * top: `--strict-config`, stdin not a terminal; in the home folder, as the model list, so a folder's project layer is
 * not part of it), then the copy removed. `args`: the launch's own (`--no-daemon -c tui.status_line=…`). Prints the
 * stage's line, NUL, then what Codex said (at most 4000 bytes).
 */
export function codexCheckScript(command: string, file: string, id: string, args: readonly string[]): string {
  const run = `${q(command)} --strict-config --profile "$n" ${args.map(q).join(' ')} </dev/null 2>&1 >/dev/null`;
  return `${HOME}\n${PRIVATE}\n${FILE_STATE}\n${STAGE}
m=$(umask)
umask 077
r=$(lectern_stage ${settingsPathExpression(file)} ${q(id.toLowerCase())})
umask "$m"
printf '%s\\0' "$r"
case $r in (p:*) n=\${r#p:} ;; (l:*) n=$(printf '%s\\n' "$r" | head -n 1); n=\${n#l:} ;; (*) exit 0 ;; esac
cd "$HOME" 2>/dev/null || cd /
if command -v timeout >/dev/null 2>&1; then o=$(timeout 30 ${run} | head -c 4000); else o=$(${run} | head -c 4000); fi
case $r in (l:*) rm -f "$(printf '%s\\n' "$r" | sed -n 2p)" "$(printf '%s\\n' "$r" | sed -n 3p)" 2>/dev/null ;; esac
printf '%s' "$o"`;
}
/** Codex stops at its terminal check once the whole configuration loaded (tui/src/lib.rs). */
const LOADED = /\bstdin is not a terminal\b/u;
/**
 * What codexCheckScript printed, for the file the user typed (`file`): `ok`, or Codex's own complaint as an issue, its
 * place (`line:column`) and file: Lectern's copy goes by the user's path, another file (config.toml) by its own. The
 * source line Codex quotes under it stays out (it may hold a token).
 */
export function parseCodexCheck(output: string, file: string, id: string): { ok: true; issues?: undefined } | { ok?: undefined; issues: SettingsValidationIssue[] } {
  const at = output.indexOf('\0'), staged = at < 0 ? output : output.slice(0, at), said = at < 0 ? '' : output.slice(at + 1);
  parseCodexStage(staged, id);
  if (LOADED.test(said)) return { ok: true };
  const own = (path: string) => path.endsWith(`/${codexProfileName(id)}.config.toml`) || path.endsWith(`/codex-${id.toLowerCase()}.config.toml`)
    || /^p:/u.test(staged) && path.endsWith(`/${staged.slice(2)}.config.toml`);
  const lines = said.split(/\r?\n/u).map(line => line.trimEnd());
  for (const line of lines) {
    const where = /^(\/.*?):(\d+):(\d+): (.+)$/u.exec(line);
    if (where) return { issues: [{ file: own(where[1]) ? file : where[1], path: `${where[2]}:${where[3]}`, message: where[4] }] };
  }
  const first = lines.find(line => /^Error\b/u.test(line) && !/^Error loading config\.toml:?$/u.test(line)) ?? lines.find(Boolean) ?? '';
  const message = first.replace(/^Error(?: loading configuration)?:\s*/u, '').replace(/(\/\S*?\/)(?:lectern-[0-9a-f-]{36}|codex-[0-9a-f-]{36})\.config\.toml/giu, file);
  return { issues: [{ file, path: '', message: message || t('codexSettings.unchecked', { output: said.trim().slice(0, 200) || '—' }) }] };
}
