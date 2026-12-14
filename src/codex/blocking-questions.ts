/**
 * Codex CLI's questions in the sessions Lectern starts: both kinds by default (the user's decision, 2026-12-14; blocking
 * only from 2026-12-12), blocking only when Settings → Session turns the non-blocking ones off (this file's catalog copy).
 * Codex 0.177.3 (core/src/tools/spec_plan.rs) offers
 * - request_user_input (blocking; Lectern's question card) while `[tools.experimental_request_user_input] enabled`
 *   (default true), answered in Default mode only with `features.default_mode_request_user_input` (UnderDevelopment,
 *   off by default; Plan mode always);
 * - request_user_input_async (non-blocking) under the same switch when the model's catalog entry lists
 *   `request_user_input_async` or its older name `send_user_message_async` in experimental_supported_tools.
 * No setting turns the second off alone, so Lectern starts Codex with `-c features.default_mode_request_user_input=true`
 * (always: the blocking one answers in Default mode too) and, the non-blocking ones off, `-c model_catalog_json=<copy>`:
 * the catalog Codex would use there, those two entries renamed (codexCatalogPrelude).
 * Both keys are in -c's frozen list (utils/cli/src/legacy_fields.rs) and -c is above every file layer (a settings
 * file's profile included), so nothing of the user's changes. Sandbox-probed (scratch/codex/impl/async-probe/).
 */
import { quoteShell as q } from '../backend/transport';
import { CODEX_CONFIG_AWK, CODEX_CONFIG_KEYS } from './models';
import { SHELL_ALIVE } from '../shared/shell-alive';

/** The catalog entries that offer request_user_input_async. */
export const CODEX_ASYNC_QUESTION_TOOLS = ['request_user_input_async', 'send_user_message_async'] as const;
/** What an entry becomes in Lectern's copy: a name Codex knows no tool by. */
export const CODEX_TOOL_OFF = 'lectern-off:';
/** Blocking questions in Default mode too. */
export const CODEX_DEFAULT_MODE_QUESTIONS = 'features.default_mode_request_user_input=true';

/**
 * A catalog (JSON, compact or pretty) with every CODEX_ASYNC_QUESTION_TOOLS string inside an `experimental_supported_tools`
 * array renamed (CODEX_TOOL_OFF + name), nothing else changed: the same string elsewhere (an object key, a prompt's
 * text) stays. POSIX awk, LC_ALL=C: as CODEX_MODELS_AWK, each line is masked (an escape pair becomes two placeholder
 * bytes) and split at its quotes; the pieces between strings are scanned byte by byte for `:`, `[`, `]`, the strings
 * compared whole. Lines that cannot matter are printed as they are (the bundled catalog is one line of about 1 MB).
 */
export const CODEX_CATALOG_FILTER_AWK = String.raw`function between(seg,   i, n, c) {
  n = length(seg)
  for (i = 1; i <= n; i++) {
    c = substr(seg, i, 1)
    if (c == " " || c == "\t" || c == "\r") continue
    if (inside) { if (c == "]") inside = 0; continue }
    if (key == 1) key = (c == ":") ? 2 : 0
    else if (key == 2) { inside = (c == "["); key = 0 }
  }
}
BEGIN { n = split(tools, names, ","); for (i = 1; i <= n; i++) off[names[i]] = 1 }
!inside && !key && index($0, "experimental_supported_tools") == 0 { print; next }
{
  line = $0; masked = line
  gsub(/\\./, "__", masked)
  n = split(masked, piece, "\"")
  pos = 1
  for (p = 1; p <= n; p++) {
    len = length(piece[p]); text = substr(line, pos, len)
    if (p % 2) between(piece[p])
    else {
      if (key) key = 0
      if (inside && (text in off)) text = prefix text
      else if (!inside && text == "experimental_supported_tools") key = 1
    }
    printf "%s%s", text, (p < n) ? "\"" : ""
    pos += len + 1
  }
  printf "\n"
}`;

/** Where a launch's profile is on the target, for the two keys that change the catalog (model_catalog_json,
 * model_provider): `codex debug models` takes no --profile. A shell word (quoted, or a `"$…"` expression). */
export interface CodexCatalogOptions { command: string; profileFile?: string }
const off = (awk: string) => `LC_ALL=C awk -v tools=${q(CODEX_ASYNC_QUESTION_TOOLS.join(','))} -v prefix=${q(CODEX_TOOL_OFF)} ${q(awk)}`;

/**
 * The pane's shell before `exec codex …"$@"`: the catalog Codex would use there, copied with the non-blocking question
 * tools renamed (CODEX_CATALOG_FILTER_AWK) into Lectern's private folder (settings-file.ts's, 0700) as
 * `codex-catalog-<pid>.json`, and `set -- -c model_catalog_json=<copy>` (a path is no TOML value: -c takes it as a
 * string). The catalog: the profile's model_catalog_json file when it names one; else what `codex debug models` prints
 * in this folder (config.toml's model_catalog_json, the provider's catalog: models_cache.json when fresh, else fetched as
 * Codex does at start, the built-in one for a custom provider; `-c model_provider=…` when the profile names one);
 * else the built-in one (`--bundled`). A watcher removes the copy once Codex (this shell's pid, which exec keeps) is
 * gone, and copies of Codex processes that are gone are swept. When nothing can be staged, `set --`: Codex as it is.
 */
export function codexCatalogPrelude({ command, profileFile }: CodexCatalogOptions): string {
  const codex = q(command), filter = off(CODEX_CATALOG_FILTER_AWK);
  const profile = profileFile ? `k=$(LC_ALL=C awk -v keys=${q(CODEX_CONFIG_KEYS.join(','))} ${q(CODEX_CONFIG_AWK)} ${profileFile} 2>/dev/null)
lectern_key() { v=$(printf '%s\\n' "$k" | sed -n "s/^k\t$1\t//p" | tail -n 1); case $v in (\\"*\\") v=\${v#\\"}; v=\${v%\\"} ;; ("'"*"'") v=\${v#"'"}; v=\${v%"'"} ;; esac; printf '%s' "$v"; }
f=$(lectern_key model_catalog_json); case $f in ("~/"*) f=$HOME/\${f#"~/"} ;; (/*) ;; (*) f= ;; esac
p=$(lectern_key model_provider)` : 'f= p=';
  return `${SHELL_ALIVE}
lectern_bounded() { if command -v timeout >/dev/null 2>&1; then timeout 20 "$@"; else "$@"; fi; }
c= root=\${TMPDIR:-/tmp}
case $root in (/*) ;; (*) root=/tmp ;; esac
pdir=\${root%/}/lectern-settings-$(id -u)
(umask 077; mkdir "$pdir" 2>/dev/null) || :
if [ -d "$pdir" ] && [ -O "$pdir" ] && [ ! -L "$pdir" ] && chmod 700 "$pdir" 2>/dev/null; then
  for y in "$pdir"/codex-catalog-*.json; do
    [ -f "$y" ] || continue
    n=\${y##*/codex-catalog-}; n=\${n%.json}
    case $n in (''|*[!0-9]*) continue ;; esac
    lectern_alive "$n" || rm -f "$y"
  done
  t=$(cd -P "$pdir" && umask 077 && mktemp .catalog.XXXXXX) && t=$pdir/$t || t=
  if [ -n "$t" ]; then
    ${profile}
    # The catalog Codex would use: the profile's file; a provider's (debug models); a ChatGPT sign-in's, as Codex cached
    # it from the account (models_cache.json: Codex 0.177.4's debug models gives the built-in catalog there, without the
    # account's models, and /model then refused them); else debug models.
    lectern_catalog() {
      if [ -n "$f" ]; then cat "$f"; return; fi
      if [ -n "$p" ]; then lectern_bounded ${codex} -c "model_provider=$p" debug models; return; fi
      h=\${CODEX_HOME:-$HOME/.codex}
      case $(lectern_bounded ${codex} login status 2>&1 | head -n 1) in
        ('Logged in using ChatGPT'*) if grep -q '"models"' "$h/models_cache.json" 2>/dev/null; then cat "$h/models_cache.json"; return; fi ;;
      esac
      lectern_bounded ${codex} debug models
    }
    lectern_catalog </dev/null 2>/dev/null | ${filter} > "$t" 2>/dev/null
    grep -q '"models"' "$t" 2>/dev/null || lectern_bounded ${codex} debug models --bundled </dev/null 2>/dev/null | ${filter} > "$t" 2>/dev/null
    if grep -q '"models"' "$t" 2>/dev/null && chmod 600 "$t" && mv -f "$t" "$pdir/codex-catalog-$$.json"; then c=$pdir/codex-catalog-$$.json; else rm -f "$t"; fi
  fi
fi
if [ -n "$c" ]; then
  ( trap '' HUP INT TERM; while lectern_alive $$; do sleep 3; done; rm -f "$c" ) </dev/null >/dev/null 2>&1 &
  set -- -c "model_catalog_json=$c"
else set --; fi
`;
}
