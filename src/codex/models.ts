// Codex CLI's models, reasoning efforts and new-session defaults as Lectern's ModelCatalog (docs/adding-a-cli.md,
// step 5). Everything comes from files on the target and two commands that neither go online nor touch the sign-in
// (research/config-models.md §4, §7): the model catalog Codex last fetched for the account ($CODEX_HOME/models_cache.json),
// or the configuration's own catalog file (model_catalog_json), or the one built into codex (`codex debug models
// --bundled`); a few keys of config.toml, the --profile's file and the project's .codex/config.toml; and `codex login
// status`, reduced on the target to how it is signed in. Only the model fields below and those keys leave the machine:
// the catalogs' prompts and instructions, the cache's account identity, other configuration values and the sign-in's
// details never do. One target command (codexModelsScript) answers it all; codexModelCatalog builds the list.
import { EFFORT_LEVELS, isEffortLevel, isModelValue, type CodexCatalogInfo, type CodexModelContext, type CodexRoute, type EffortLevel,
  type ModelCatalog, type ModelChoice } from '../shared/model-catalog';
import { quoteShell as q } from '../backend/transport';
import { settingsPathExpression } from '../backend/conversation-settings';
import { agentWords, t } from '../shared/i18n';

/** The fields of a catalog row Lectern reads (protocol/src/openai_models.rs ModelInfo); the rest of the row stays put. */
export const CODEX_MODEL_FIELDS = ['slug', 'display_name', 'description', 'default_reasoning_level', 'supported_reasoning_levels', 'visibility',
  'supported_in_api', 'priority', 'service_tiers', 'default_service_tier', 'additional_speed_tiers', 'context_window', 'max_context_window',
  'auto_compact_token_limit', 'effective_context_window_percent'] as const;

/**
 * A Codex model catalog ({"models": [{…}, …]}, or a bare array: models_cache.json, `codex debug models --bundled`, a
 * model_catalog_json file) to one line of JSON per model with only the keys in `keep` (comma-separated), values as
 * written. POSIX awk, run with LC_ALL=C (bytes): each line is masked (an escape pair becomes two placeholder bytes, so
 * no quote inside a string is left) and split at its quotes, the odd pieces being what lies between strings (scanned
 * byte by byte: braces, brackets, commas, colons, numbers) and the even ones whole strings (copied from the original
 * line). The bundled catalog is one line of about 1 MB, the cache 13 rows of about 50 KB each, mostly instructions.
 */
export const CODEX_MODELS_AWK = String.raw`function finish() {
  if (cap) { out = out (out == "" ? "" : ",") key[model] ":" val; cap = 0 }
  key[model] = ""
}
function ch(c) {
  if (c == " " || c == "\t" || c == "\r") return
  if (c == "{" || c == "[") {
    if (cap) val = val c
    depth++; type[depth] = c; key[depth] = ""; expect[depth] = "key"
    if (c == "[") { if (!arr && (depth == 1 || (depth == 2 && type[1] == "{" && key[1] == "\"models\""))) arr = depth }
    else if (arr && depth == arr + 1 && !model) { model = depth; out = "" }
    return
  }
  if (c == "}" || c == "]") {
    if (model && depth == model) { finish(); if (out != "") print "{" out "}"; model = 0; depth--; return }
    if (cap) val = val c
    if (depth == arr) arr = 0
    depth--
    return
  }
  if (model && depth == model && c == ",") { finish(); expect[depth] = "key"; return }
  if (model && depth == model && c == ":") { if (key[depth] in want) { cap = 1; val = "" }; expect[depth] = "value"; return }
  if (cap) { val = val c; return }
  if (c == ",") { if (type[depth] == "{") { expect[depth] = "key"; key[depth] = "" } }
  else if (c == ":") expect[depth] = "value"
}
function str(tok) {
  if (type[depth] == "{" && expect[depth] == "key" && !(cap && depth > model)) { key[depth] = tok; return }
  if (cap) val = val tok
}
BEGIN { n = split(keep, names, ","); for (i = 1; i <= n; i++) want["\"" names[i] "\""] = 1 }
{
  line = $0; masked = line
  gsub(/\\./, "__", masked)
  parts = split(masked, piece, "\"")
  pos = 1
  for (p = 1; p <= parts; p++) {
    len = length(piece[p])
    if (p % 2 == 0) { if (p < parts) str(substr(line, pos - 1, len + 2)) }
    else { seg = piece[p]; for (i = 1; i <= len; i++) ch(substr(seg, i, 1)) }
    pos += len + 1
  }
}`;

/** The configuration keys Lectern reads (top level only; research/config-models.md §2, §7). Every other key's value stays
 * on the machine: config.toml holds providers' headers, tokens and commands. `profile` is the legacy selector Codex
 * 0.177.3 refuses to start with; model_catalog_json is the path of a catalog file that replaces Codex's own. */
export const CODEX_CONFIG_KEYS = ['model', 'model_reasoning_effort', 'service_tier', 'model_provider', 'model_context_window',
  'model_auto_compact_token_limit', 'profile', 'model_catalog_json'] as const;
export type CodexConfigKey = typeof CODEX_CONFIG_KEYS[number];

/**
 * A config.toml's lines for those keys, `k<TAB>key<TAB>value` with the value's TOML token as written (a "basic" or
 * 'literal' string, a number), and the trust saved for the folders in $LECTERN_CODEX_DIRS (newline-separated: the
 * project's folders), `t<TAB>folder<TAB>value` from `[projects."<folder>"] trust_level = …`. Keys are read before the
 * first table only (top-level), except trust_level in those project tables; comments and the rest are skipped. A
 * `key = value` after a table header belongs to that table, so `[model_providers.x] model = …` is not read.
 */
export const CODEX_CONFIG_AWK = String.raw`function token(rest,  v) {
  sub(/^[ \t]*/, "", rest)
  if (match(rest, /^"([^"\\]|\\.)*"/)) return substr(rest, RSTART, RLENGTH)
  if (match(rest, /^'[^']*'/)) return substr(rest, RSTART, RLENGTH)
  if (match(rest, /^[^ \t#]+/)) return substr(rest, RSTART, RLENGTH)
  return ""
}
BEGIN {
  n = split(keys, names, ","); for (i = 1; i <= n; i++) want[names[i]] = 1
  n = split(ENVIRON["LECTERN_CODEX_DIRS"], d, "\n"); for (i = 1; i <= n; i++) if (d[i] != "") dir[d[i]] = 1
  table = ""
}
/^[ \t]*\[/ {
  line = $0; sub(/^[ \t]*/, "", line); table = "?"; project = ""
  name = ""
  if (match(line, /^\[[ \t]*projects[ \t]*\.[ \t]*"([^"\\]|\\.)*"[ \t]*\]/)) {
    name = substr(line, RSTART, RLENGTH); sub(/^\[[ \t]*projects[ \t]*\.[ \t]*"/, "", name); sub(/"[ \t]*\]$/, "", name)
    gsub(/\\"/, "\"", name); gsub(/\\\\/, "\\", name)
  } else if (match(line, /^\[[ \t]*projects[ \t]*\.[ \t]*'[^']*'[ \t]*\]/)) {
    name = substr(line, RSTART, RLENGTH); sub(/^\[[ \t]*projects[ \t]*\.[ \t]*'/, "", name); sub(/'[ \t]*\]$/, "", name)
  }
  if (name != "" && (name in dir)) project = name
  next
}
{
  if (!match($0, /^[ \t]*("[A-Za-z0-9_]+"|[A-Za-z0-9_]+)[ \t]*=/)) next
  k = substr($0, RSTART, RLENGTH); rest = substr($0, RSTART + RLENGTH)
  sub(/^[ \t]*/, "", k); sub(/[ \t]*=$/, "", k); gsub(/"/, "", k)
  if (table == "" && (k in want)) { v = token(rest); if (v != "" && length(v) <= 1024) print "k\t" k "\t" v }
  else if (project != "" && k == "trust_level") { v = token(rest); if (v != "" && length(v) <= 64) print "t\t" project "\t" v }
}`;

/** What a catalog read last time (CodexCatalogs.known): a source whose signature is unchanged prints `=` in place of its
 * rows, and the rows already parsed stand. */
export interface CodexKnownSources { home: string; signatures: Record<string, string> }

/** `codex login status` reduced on the target to how it is signed in: its first line names the way ("Logged in using
 * ChatGPT", "API key configured - sk-…" with part of the key, "Not logged in"), and only that word leaves the machine. */
export const CODEX_LOGIN_CASE = `case $s in
  ('Logged in using ChatGPT'*) printf chatgpt ;;
  ('API key configured'*) printf apikey ;;
  ('Not logged in'*) printf none ;;
  ('Logged in using'*) printf other ;;
  (*) printf unknown ;;
esac`;

/**
 * The one target command for codexModelCatalog: NUL-separated sections (parseCodexModelsOutput) — CODEX_HOME, the
 * version, the sign-in, config.toml's keys, the profile's, each project layer's (`@<folder>` then its keys, from the
 * project root to `cwd`), and the catalogs (`@<source> <path> <signature>` then one line per model, or `=` when
 * `known` has that signature): every model_catalog_json named by a layer, models_cache.json with the built-in provider,
 * and the built-in catalog when neither gave rows. The project root is the nearest folder up from `cwd` with a .git
 * (Codex's default project_root_markers), else `cwd` alone. `command`: how to run codex there (quoted by the caller).
 */
/** A --profile name: its file is `$CODEX_HOME/<name>.config.toml` (Codex's rule, protocol/src/config_types.rs). */
export const CODEX_PROFILE = /^[A-Za-z0-9_-]{1,64}$/;
/** `profileFile`: a conversation's settings file (settings-file.ts), read as the profile's layer (a path as the user typed
 * it: absolute or `~/`). */
export function codexModelsScript(options: { command: string; cwd?: string; profile?: string; profileFile?: string; known?: CodexKnownSources }): string {
  const { command, cwd = '~', profile, profileFile, known } = options;
  if (profile !== undefined && !CODEX_PROFILE.test(profile)) throw new Error(`Not a Codex CLI profile name: ${JSON.stringify(profile)}`);
  const codex = q(command);
  const where = cwd === '~' ? '"$HOME"' : cwd.startsWith('~/') ? `"$HOME"/${q(cwd.slice(2))}` : q(cwd);
  const bounded = (run: string) => `if command -v timeout >/dev/null 2>&1; then timeout 30 ${run}; else ${run}; fi`;
  const config = (file: string) => `LC_ALL=C LECTERN_CODEX_DIRS="$dirs" awk -v keys=${q(CODEX_CONFIG_KEYS.join(','))} ${q(CODEX_CONFIG_AWK)} ${file} 2>/dev/null`;
  const rows = `LC_ALL=C awk -v keep=${q(CODEX_MODEL_FIELDS.join(','))} ${q(CODEX_MODELS_AWK)}`;
  // The signatures Lectern already has rows for, as `home<TAB>source path<TAB>signature`.
  const seen = known ? Object.entries(known.signatures).map(([source, signature]) => q(`${known.home}\t${source}\t${signature}`)) : [];
  const value = (key: CodexConfigKey, from: string) => `printf '%s\\n' ${from} | sed -n 's/^k\t${key}\t//p'`;
  return `home=\${CODEX_HOME:-$HOME/.codex}
here=$(cd ${where} 2>/dev/null && pwd -P) || here=
dirs= d=$here root=
while [ -n "$d" ]; do
  dirs="$d
$dirs"
  if [ -e "$d/.git" ]; then root=$d; break; fi
  case $d in (/) break ;; esac
  d=\${d%/*}; [ -n "$d" ] || d=/
done
[ -n "$root" ] || dirs=$here
unquote() { case $1 in (\\"*\\") v=\${1#\\"}; v=\${v%\\"} ;; ("'"*"'") v=\${1#"'"}; v=\${v%"'"} ;; (*) v=$1 ;; esac; printf '%s' "$v"; }
signature() { cksum < "$1" 2>/dev/null | awk '{ print $1 "-" $2 }'; }
known() { case "$home\t$1\t$2" in (${seen.join('|') || "''"}) return 0 ;; esac; return 1; }
catalog() {
  printf '@%s %s %s\\n' "$1" "\${3:--}" "$2"
  if [ -n "$3" ] && known "$1 $2" "$3"; then printf '=\\n'; elif [ -n "$3" ]; then ${rows} "$2"; fi
}
printf '%s\\0' "$home"
${codex} --version </dev/null 2>/dev/null | head -n 1; printf '\\0'
s=$(${bounded(`${codex} login status </dev/null 2>&1`)} | head -n 1)
${CODEX_LOGIN_CASE}
printf '\\0'
user=$([ -f "$home/config.toml" ] && ${config('"$home/config.toml"')})
printf '%s\\0' "$user"
own=${profile ? `$([ -f "$home"/${q(`${profile}.config.toml`)} ] && ${config(`"$home"/${q(`${profile}.config.toml`)}`)})`
  : profileFile ? `$(f=${settingsPathExpression(profileFile)}; [ -f "$f" ] && ${config('"$f"')})` : ''}
printf '%s\\0' "$own"
layers=$(printf '^%s\\n' "$root"; printf '%s\\n' "$dirs" | while IFS= read -r d; do
  [ -n "$d" ] && [ -f "$d/.codex/config.toml" ] || continue
  [ "$(cd "$d/.codex" 2>/dev/null && pwd -P)" = "$(cd "$home" 2>/dev/null && pwd -P)" ] && continue
  printf '@%s\\n' "$d"
  ${config('"$d/.codex/config.toml"')}
done)
printf '%s\\0' "$layers"
found=$(${value('model_catalog_json', '"$user" "$own" "$layers"')} | while IFS= read -r v; do
  p=$(unquote "$v")
  case $p in ("~/"*) p=$HOME/\${p#"~/"} ;; esac
  case $p in (/*) if [ -f "$p" ]; then catalog catalog-json "$p" "$(signature "$p")"; else catalog catalog-json "$p" ''; fi ;; esac
done)
provider=$(unquote "$(${value('model_provider', '"$user" "$own"')} | tail -n 1)")
case $found in (*'
{'*|'{'*|*'
='*|'='*) ;; (*)
  case $provider in ('' | openai)
    f=$home/models_cache.json
    [ -f "$f" ] && found="$found
$(catalog cache "$f" "$(signature "$f")")" ;;
  esac ;;
esac
case $found in (*'
{'*|'{'*|*'
='*|'='*) ;; (*)
  version=$(${codex} --version </dev/null 2>/dev/null | head -n 1 | tr -c 'A-Za-z0-9.\\n-' '_')
  if [ -n "$version" ] && known "bundled -" "$version"; then found="$found
@bundled $version -
="
  else found="$found
@bundled \${version:-unknown} -
$(${bounded(`${codex} debug models --bundled </dev/null 2>/dev/null`)} | ${rows})"
  fi ;;
esac
printf '%s' "$found"`;
}

/** A catalog row as Lectern keeps it (CODEX_MODEL_FIELDS). */
export interface CodexModelRow {
  slug: string; displayName: string; description?: string;
  /** default_reasoning_level and supported_reasoning_levels as the catalog gives them (custom levels included). */
  defaultEffort?: string; efforts: { effort: string; description?: string }[];
  /** visibility other than "list": Codex's /model picker leaves it out. */
  hidden: boolean;
  /** supported_in_api: false: only with a ChatGPT sign-in (ModelPreset::filter_by_auth). */
  inApi: boolean;
  priority: number;
  serviceTiers: { id: string; name: string; description?: string }[]; defaultServiceTier?: string; speedTiers: string[];
  contextWindow?: number; maxContextWindow?: number; autoCompactLimit?: number;
  /** effective_context_window_percent; 95 when absent (openai_models.rs). */
  percent: number;
}

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const words = (value: unknown, limit = 512) => typeof value === 'string' && value.trim() && value.length <= limit ? value.trim() : undefined;
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;

/** One model line of CODEX_MODELS_AWK; undefined when it is not a usable row (no slug that can be a model argument). */
export function codexModelRow(line: string): CodexModelRow | undefined {
  let data: Record<string, unknown>;
  try { data = record(JSON.parse(line)); } catch { return; }
  const slug = words(data.slug, 200);
  if (!slug || !isModelValue(slug)) return;
  const efforts = (Array.isArray(data.supported_reasoning_levels) ? data.supported_reasoning_levels : []).flatMap(item => {
    const level = words(record(item).effort, 64), description = words(record(item).description);
    return level ? [{ effort: level, ...(description && { description }) }] : [];
  });
  const serviceTiers = (Array.isArray(data.service_tiers) ? data.service_tiers : []).flatMap(item => {
    const id = words(record(item).id, 64), name = words(record(item).name, 64), description = words(record(item).description);
    return id ? [{ id, name: name ?? id, ...(description && { description }) }] : [];
  });
  const percent = typeof data.effective_context_window_percent === 'number' && data.effective_context_window_percent > 0
    && data.effective_context_window_percent <= 100 ? data.effective_context_window_percent : 95;
  const description = words(data.description, 1024), defaultEffort = words(data.default_reasoning_level, 64);
  const defaultServiceTier = words(data.default_service_tier, 64);
  return { slug, displayName: words(data.display_name, 256) ?? slug, ...(description && { description }), ...(defaultEffort && { defaultEffort }), efforts,
    hidden: data.visibility !== 'list', inApi: data.supported_in_api !== false,
    priority: typeof data.priority === 'number' && Number.isFinite(data.priority) ? data.priority : Number.MAX_SAFE_INTEGER,
    serviceTiers, ...(defaultServiceTier && { defaultServiceTier }),
    speedTiers: (Array.isArray(data.additional_speed_tiers) ? data.additional_speed_tiers : []).flatMap(item => words(item, 64) ?? []),
    ...(count(data.context_window) && { contextWindow: count(data.context_window) }),
    ...(count(data.max_context_window) && { maxContextWindow: count(data.max_context_window) }),
    ...(count(data.auto_compact_token_limit) && { autoCompactLimit: count(data.auto_compact_token_limit) }), percent };
}

/** A TOML value token as CODEX_CONFIG_AWK prints it: a basic string (TOML's escapes are JSON's plus \U and \e), a
 * literal string, an integer (underscores allowed); anything else as written. */
export function tomlValue(token: string): string | number {
  if (/^"(?:[^"\\]|\\.)*"$/u.test(token)) {
    const json = token.replace(/\\U([0-9A-Fa-f]{8})/gu, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)).replace(/[\\"]/gu, m => `\\${m}`))
      .replace(/\\e/gu, '\\u001b');
    try { return JSON.parse(json) as string; } catch { return token.slice(1, -1); }
  }
  if (/^'[^']*'$/u.test(token)) return token.slice(1, -1);
  if (/^[+-]?\d(?:_?\d)*$/u.test(token)) return Number(token.replace(/_/gu, ''));
  return token;
}

/** One configuration file's lines (CODEX_CONFIG_AWK): its keys and the project trust it saves. */
export interface CodexConfigLines { values: Partial<Record<CodexConfigKey, string | number>>; trust: Record<string, string> }
export function codexConfigLines(text: string): CodexConfigLines {
  const lines: CodexConfigLines = { values: {}, trust: {} };
  for (const line of text.split('\n')) {
    const [kind, name, token] = [line.slice(0, 1), line.slice(2, line.indexOf('\t', 2)), line.slice(line.indexOf('\t', 2) + 1)];
    if (line[1] !== '\t' || line.indexOf('\t', 2) < 0) continue;
    if (kind === 'k' && (CODEX_CONFIG_KEYS as readonly string[]).includes(name)) lines.values[name as CodexConfigKey] = tomlValue(token);
    else if (kind === 't') { const level = tomlValue(token); if (typeof level === 'string') lines.trust[name] = level; }
  }
  return lines;
}

export type CodexLogin = 'chatgpt' | 'apikey' | 'none' | 'other' | 'unknown';
export interface CodexCatalogRead {
  source: CodexCatalogInfo['source'];
  /** The file (`-` for the built-in catalog). */
  path: string;
  /** cksum of the file, codex's version for the built-in catalog; absent: the file is not there. */
  signature?: string;
  /** Its rows; undefined when unchanged since `known` (CodexCatalogs.resolve fills them in). */
  rows?: CodexModelRow[];
}
/** What codexModelsScript printed. */
export interface CodexModelsOutput {
  home: string; version?: string; login: CodexLogin;
  user: CodexConfigLines; profile: CodexConfigLines;
  /** The project root ("" without a .git up from the folder: the folder alone), and each layer from it to the folder. */
  root: string; layers: { dir: string; lines: CodexConfigLines }[];
  catalogs: CodexCatalogRead[];
}

const LOGINS: readonly CodexLogin[] = ['chatgpt', 'apikey', 'none', 'other', 'unknown'];
export function parseCodexModelsOutput(stdout: string): CodexModelsOutput {
  const [home = '', version = '', login = '', user = '', profile = '', layerText = '', catalogText = ''] = stdout.split('\0');
  const layers: CodexModelsOutput['layers'] = [];
  let root = '';
  for (const line of layerText.split('\n')) {
    if (line.startsWith('^')) root = line.slice(1);
    else if (line.startsWith('@')) layers.push({ dir: line.slice(1), lines: { values: {}, trust: {} } });
    else if (layers.length) layers[layers.length - 1].lines = merged(layers[layers.length - 1].lines, codexConfigLines(line));
  }
  const catalogs: CodexCatalogRead[] = [];
  for (const line of catalogText.split('\n')) {
    const head = /^@(catalog-json|cache|bundled) (\S+) (.*)$/u.exec(line);
    if (head) { catalogs.push({ source: head[1] as CodexCatalogRead['source'], path: head[3], ...(head[2] !== '-' && { signature: head[2] }), rows: [] }); continue; }
    const current = catalogs.at(-1);
    if (!current) continue;
    if (line === '=') current.rows = undefined;
    else if (line.startsWith('{') && current.rows) { const row = codexModelRow(line); if (row) current.rows.push(row); }
  }
  const named = /^codex-cli (\d+\.\d+\.\d+\S*)/u.exec(version.trim())?.[1];
  return { home: home.trim(), ...(named && { version: named }), login: (LOGINS as readonly string[]).includes(login.trim()) ? login.trim() as CodexLogin : 'unknown',
    user: codexConfigLines(user), profile: codexConfigLines(profile), root, layers, catalogs };
}

function merged(a: CodexConfigLines, b: CodexConfigLines): CodexConfigLines {
  return { values: { ...a.values, ...b.values }, trust: { ...a.trust, ...b.trust } };
}

/** The keys a project's .codex/config.toml may not set (config/src/loader/mod.rs PROJECT_LOCAL_CONFIG_DENYLIST). */
const PROJECT_DENIED: readonly CodexConfigKey[] = ['model_provider', 'profile'];

/** The configuration a new session in the folder starts with, as Codex layers it (config/src/loader/README.md):
 * config.toml, the --profile's file over it, then each project layer from the project root to the folder over those
 * — a project layer only when its folder is trusted: the first trust_level saved for the folder, else for the project
 * root, is "trusted" (decision_for_dir; the git checkout root of a worktree is not looked up). */
export interface CodexConfig {
  model?: string; effort?: string; serviceTier?: string;
  /** model_provider, "openai" when unset. */
  provider: string;
  contextWindow?: number; autoCompactLimit?: number;
  /** model_catalog_json as written (a path; `~/` is the home folder). */
  catalogJson?: string;
  /** config.toml's legacy `profile = "…"` (Codex 0.177.3 refuses to start with it). */
  legacyProfile?: string;
  /** The project layers that apply, and those left out as untrusted. */
  projects: string[]; untrusted: string[];
}
export function codexConfig(output: Pick<CodexModelsOutput, 'user' | 'profile' | 'root' | 'layers'>): CodexConfig {
  const trust = { ...output.user.trust, ...output.profile.trust };
  const trusted = (dir: string) => (trust[dir] ?? (output.root ? trust[output.root] : undefined)) === 'trusted';
  const values = { ...output.user.values, ...output.profile.values };
  const projects: string[] = [], untrusted: string[] = [];
  for (const layer of output.layers) {
    if (!trusted(layer.dir)) { untrusted.push(layer.dir); continue; }
    projects.push(layer.dir);
    for (const [key, value] of Object.entries(layer.lines.values) as [CodexConfigKey, string | number][])
      if (!PROJECT_DENIED.includes(key)) values[key] = value;
  }
  const text = (key: CodexConfigKey) => typeof values[key] === 'string' && (values[key] as string).trim() ? (values[key] as string).trim() : undefined;
  const tokens = (key: CodexConfigKey) => typeof values[key] === 'number' && Number.isSafeInteger(values[key]) && (values[key] as number) > 0 ? values[key] as number : undefined;
  const legacy = typeof output.user.values.profile === 'string' ? output.user.values.profile : undefined;
  return { ...(text('model') && { model: text('model') }), ...(text('model_reasoning_effort') && { effort: text('model_reasoning_effort')!.toLowerCase() }),
    ...(text('service_tier') && { serviceTier: text('service_tier') }), provider: text('model_provider') ?? 'openai',
    ...(tokens('model_context_window') && { contextWindow: tokens('model_context_window') }),
    ...(tokens('model_auto_compact_token_limit') && { autoCompactLimit: tokens('model_auto_compact_token_limit') }),
    ...(text('model_catalog_json') && { catalogJson: text('model_catalog_json') }), ...(legacy && { legacyProfile: legacy }), projects, untrusted };
}

/** How the machine's Codex is signed in and where it sends requests: only the built-in OpenAI provider with a ChatGPT
 * sign-in has quota (research/config-models.md §3.3); another provider (a gateway, Bedrock, Ollama…) has none. */
export function codexRoute(provider: string, login: CodexLogin): CodexRoute {
  if (provider !== 'openai') return 'gateway';
  return login === 'chatgpt' ? 'subscription' : login === 'apikey' ? 'api' : login === 'none' ? 'signed-out' : 'unknown';
}

/** A catalog row as a row of Lectern's model menu: its levels in Codex's picker order (EFFORT_LEVELS: Max and Ultra,
 * under "More reasoning…" there, listed after the rest), each with Codex's words for it; the catalog's default level.
 * A model without levels runs at its default one only (Codex switches to it directly). Custom levels Lectern doesn't
 * know are left out. */
export function codexModelChoice(row: CodexModelRow): ModelChoice {
  const supported = row.efforts.length ? row.efforts : row.defaultEffort ? [{ effort: row.defaultEffort }] : [];
  const efforts = EFFORT_LEVELS.filter(level => supported.some(item => item.effort === level));
  const effortNotes: Partial<Record<EffortLevel, string>> = {};
  for (const item of supported) if (isEffortLevel(item.effort) && 'description' in item && item.description) effortNotes[item.effort] = item.description;
  const defaultEffort = isEffortLevel(row.defaultEffort) && efforts.includes(row.defaultEffort) ? row.defaultEffort : undefined;
  return { value: row.slug, label: row.displayName, ...(row.description && { description: row.description }), efforts,
    ...(defaultEffort && { defaultEffort }), effortNotes };
}

/** A model's window and auto-compact limit with the configuration's overrides (models-manager/src/model_info.rs
 * with_config_overrides): model_context_window, no more than max_context_window; model_auto_compact_token_limit. */
export function codexModelContext(row: CodexModelRow | undefined, config: Pick<CodexConfig, 'contextWindow' | 'autoCompactLimit'>): CodexModelContext {
  const window = config.contextWindow !== undefined ? Math.min(config.contextWindow, row?.maxContextWindow ?? Infinity) : row?.contextWindow ?? row?.maxContextWindow;
  const limit = config.autoCompactLimit ?? row?.autoCompactLimit;
  return { ...(window !== undefined && { window }), percent: row?.percent ?? 95, ...(limit !== undefined && { autoCompactLimit: limit }),
    ...(config.autoCompactLimit !== undefined && { configured: true }) };
}

/** The catalog Codex itself would list from: model_catalog_json's file when set (it replaces every other), else with the
 * built-in OpenAI provider the one it last fetched (models_cache.json), else the built-in one; one that was not read
 * (missing, unreadable, no rows) gives way to the next that was. */
function chosenCatalog(output: CodexModelsOutput, config: CodexConfig): CodexCatalogRead | undefined {
  const usable = (read: CodexCatalogRead | undefined) => read?.rows?.length ? read : undefined;
  const named = config.catalogJson;
  const own = named === undefined ? undefined : output.catalogs.find(read => read.source === 'catalog-json'
    && (read.path === named || named.startsWith('~/') && read.path.endsWith(named.slice(1))));
  return usable(own) ?? (config.provider === 'openai' ? usable(output.catalogs.find(read => read.source === 'cache')) : undefined)
    ?? usable(output.catalogs.find(read => read.source === 'bundled')) ?? output.catalogs.find(read => read.rows?.length);
}

export class CodexCatalogError extends Error {}

/** Lectern's model list for a Codex CLI on a machine (CodexModelsOutput with its rows resolved, CodexCatalogs.resolve):
 * the models Codex's /model picker lists (visibility "list"; with a sign-in other than ChatGPT, only those the API
 * takes), by priority, and what a new session starts with: config's `model` (else the first listed, as Codex picks)
 * and `model_reasoning_effort` (else each model's own default level, ModelChoice.defaultEffort). */
export function codexModelCatalog(output: CodexModelsOutput, observedAt = new Date().toISOString()): ModelCatalog {
  const config = codexConfig(output), route = codexRoute(config.provider, output.login);
  const read = chosenCatalog(output, config);
  if (!read?.rows?.length) throw new CodexCatalogError(t('conversationSettings.cliFailed', agentWords('codex')));
  const shown = read.rows.map((row, order) => ({ row, order })).filter(({ row }) => !row.hidden && (route === 'subscription' || row.inApi))
    .sort((a, b) => a.row.priority - b.row.priority || a.order - b.order).map(({ row }) => row);
  const models = shown.map(codexModelChoice);
  const configured = config.model === undefined ? undefined : read.rows.find(row => row.slug === config.model);
  const context: Record<string, CodexModelContext> = {};
  for (const row of [...shown, ...configured ? [configured] : []]) context[row.slug] = codexModelContext(row, config);
  const model = config.model ?? shown[0]?.slug, effort = isEffortLevel(config.effort) ? config.effort : undefined;
  const info: CodexCatalogInfo = { home: output.home, source: read.source, route, provider: config.provider, context,
    ...(config.serviceTier && { serviceTier: config.serviceTier }), ...(config.legacyProfile && { legacyProfile: config.legacyProfile }) };
  return { observedAt, ...(output.version && { version: output.version }), models, codex: info,
    defaults: { ...(model && { model }), ...(config.model && models.some(row => row.value === config.model) && { settingModel: config.model }), ...(effort && { effort }) } };
}

/**
 * The catalogs read on each machine, by machine, CLI and CODEX_HOME (`machine`: the caller's key for the machine and
 * CLI, e.g. model-catalogs.ts catalogKey without its file): the next read sends their signatures (`known`), and a source
 * that has not changed comes back as `=` with its rows taken from here — the built-in catalog by codex's version, a
 * file by its cksum. Another CODEX_HOME on the same machine starts afresh.
 */
export class CodexCatalogs {
  private readonly machines = new Map<string, { home: string; reads: Map<string, { signature: string; rows: CodexModelRow[] }> }>();

  /** What to pass to codexModelsScript for `machine`. */
  known(machine: string): CodexKnownSources | undefined {
    const entry = this.machines.get(machine);
    if (!entry?.reads.size) return;
    return { home: entry.home, signatures: Object.fromEntries([...entry.reads].map(([source, read]) => [source, read.signature])) };
  }

  /** `output` with every `=` filled in from earlier reads, which then remember what it read. */
  resolve(machine: string, output: CodexModelsOutput): CodexModelsOutput {
    let entry = this.machines.get(machine);
    if (!entry || entry.home !== output.home) this.machines.set(machine, entry = { home: output.home, reads: new Map() });
    const catalogs = output.catalogs.map(read => {
      const key = `${read.source} ${read.path}`, before = entry!.reads.get(key);
      if (read.rows === undefined) return before && before.signature === read.signature ? { ...read, rows: before.rows } : read;
      if (read.signature !== undefined) entry!.reads.set(key, { signature: read.signature, rows: read.rows });
      else entry!.reads.delete(key);
      return read;
    });
    return { ...output, catalogs };
  }

  forget(machine: string): void { this.machines.delete(machine); }
}
