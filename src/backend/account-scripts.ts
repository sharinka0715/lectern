// The target commands of account switching (shared/accounts.ts): one POSIX sh command per step, run on the machine
// whose CLI is switched. A sign-in is only ever moved there, between where the CLI keeps it and Lectern's store on the
// same machine (~/.lectern/accounts/<cli>/<slot>/: directories 0700 and the user's own, files 0600, no symbolic
// links); its content never leaves the machine: every command prints only `key=value` lines about it (moved or not, an
// error code, who the CLI says is signed in), between a header and `end` (parseAccountReply).
//
// Codex CLI: $CODEX_HOME/auth.json (cli_auth_credentials_store "file", the default); "keyring"/"auto" on this Mac
// also its keychain item (service "Codex Auth", account "cli|" + the first 16 hex digits of the SHA-256 of
// CODEX_HOME's real path: codex-rs login/src/auth/storage.rs compute_store_key). Who: `codex login status`, then with
// ChatGPT `codex app-server`'s account/read (email, planType, workspaceName).
// Antigravity CLI: ~/.gemini/antigravity-cli/antigravity-oauth-token (legacy), or antigravity-oauth-token-unified paired
// with the 0-byte antigravity-oauth-token-unified-session mode marker; on this Mac also the keychain items service
// "gemini", accounts "antigravity" and "antigravity-unified" (go-keyring's "go-keyring-base64:" values, moved as they
// are). Who: `agy login --status` ("Signed in as <email> (Google OAuth)."); it checks the token with Google first.
// Keychain items are updated in place (`add-generic-password -U`, no -A/-T: their access list stays, so the
// authorization dialog comes once at most) and deleted only to sign out for a new sign-in.
import { quoteShell as q } from './transport';
import type { AccountCli } from '../shared/accounts';

export const ACCOUNT_HEADER = 'lectern-accounts 1';
/** A slot's name: hex (slotName in accounts.ts, a hash of the account's key). */
export const SLOT = /^[0-9a-f]{16}$/;

export interface AccountScriptOptions {
  cli: AccountCli;
  /** How to run the CLI there (`codex`, `agy`, or a test double). */
  command: string;
  /** This computer (its keychain may be used: a remote Mac's would ask on that Mac's screen). */
  local: boolean;
  /** Tests: a keychain file to use instead of the user's default one (macOS CI, `security create-keychain`). */
  keychain?: string;
}

/** Where each CLI keeps its sign-in, and the file names in a slot. `markers`: 0-byte mode selectors moved alongside the
 * sign-in (agy's `-unified-session` tells agy to read `-unified` instead of the legacy token, on Linux and macOS alike). */
const STORES = {
  codex: {
    files: [{ active: '"$lectern_home/auth.json"', file: 'auth.json' }],
    markers: [] as readonly { active: string; file: string }[],
    items: [{ service: 'Codex Auth', account: '"$(lectern_codex_key)"', file: 'kc-codex' }],
  },
  agy: {
    files: [
      { active: '"$HOME/.gemini/antigravity-cli/antigravity-oauth-token"', file: 'token' },
      { active: '"$HOME/.gemini/antigravity-cli/antigravity-oauth-token-unified"', file: 'token-unified' },
    ],
    markers: [
      { active: '"$HOME/.gemini/antigravity-cli/antigravity-oauth-token-unified-session"', file: 'token-unified-session' },
    ],
    items: [
      { service: 'gemini', account: 'antigravity', file: 'kc-antigravity' },
      { service: 'gemini', account: 'antigravity-unified', file: 'kc-antigravity-unified' },
    ],
  },
} as const;

/** The longest keychain value written back (characters). It goes to `security -i` on its standard input, one command
 * line (never in a process's arguments, which every user of a Mac can list with ps), and that line must fit
 * `security`'s line buffer; a value with characters needing quotes is refused too. go-keyring's values (Antigravity:
 * "go-keyring-base64:" and base64) fit; one that does not is never deleted or replaced. */
export const KEYCHAIN_VALUE_MAX = 3500;

/** A top-level key of config.toml (before the first table), its value unquoted. */
const TOP_KEY_AWK = `/^[ \\t]*\\[/ { exit }
{ line = $0; sub(/^[ \\t]+/, "", line)
  if (substr(line, 1, length(key)) != key) next
  rest = substr(line, length(key) + 1)
  if (rest !~ /^[ \\t]*=/) next
  sub(/^[ \\t]*=[ \\t]*/, "", rest)
  if (rest ~ /^"/) { sub(/^"/, "", rest); sub(/".*$/, "", rest) }
  else if (rest ~ /^'/) { sub(/^'/, "", rest); sub(/'.*$/, "", rest) }
  else sub(/[ \\t#].*$/, "", rest)
  print rest; exit }`;

/** What every account command starts with: the header, the machine's system, the CLI's store and Lectern's slots for
 * it, and the helpers (keychain access only on this Mac, and only where the CLI keeps its sign-in there). */
function prelude({ cli, command, local, keychain }: AccountScriptOptions): string {
  if (keychain !== undefined && !/^[\w./-]+$/.test(keychain)) throw new Error('A test keychain path is plain');
  const kc = keychain ? ` ${q(keychain)}` : '', kcLine = keychain ? ` "${keychain}"` : '';
  const codex = cli === 'codex' ? `lectern_home=\${CODEX_HOME:-$HOME/.codex}
lectern_top() { [ -f "$lectern_home/config.toml" ] && LC_ALL=C awk -v key="$1" ${q(TOP_KEY_AWK)} "$lectern_home/config.toml" 2>/dev/null; }
lectern_codex_key() { lectern_d=$(cd "$lectern_home" 2>/dev/null && pwd -P) || return 1; printf 'cli|%s' "$(printf '%s' "$lectern_d" | shasum -a 256 2>/dev/null | cut -c 1-16)"; }
lectern_store=$(lectern_top cli_auth_credentials_store); lectern_store=\${lectern_store:-file}
lectern_kc_on=0
case $lectern_store in (keyring|auto) [ "$lectern_sys" = Darwin ] && [ ${Number(local)} = 1 ] && lectern_kc_on=1 ;; esac
` : `lectern_kc_on=0
[ "$lectern_sys" = Darwin ] && [ ${Number(local)} = 1 ] && lectern_kc_on=1
`;
  return `lectern_field() { printf '%s=%s\\n' "$1" "$2"; }
lectern_bounded() { lectern_s=$1; shift; if command -v timeout >/dev/null 2>&1; then timeout "$lectern_s" "$@"; else "$@"; fi; }
printf '%s\\n' ${q(ACCOUNT_HEADER)}
umask 077
lectern_sys=$(uname -s 2>/dev/null)
lectern_field system "$lectern_sys"
lectern_cmd=${q(command)}
V="$HOME/.lectern/accounts/${cli}"
${codex}lectern_kc_has() { security find-generic-password -s "$1" -a "$2"${kc} >/dev/null 2>&1; }
lectern_kc_read() { security find-generic-password -s "$1" -a "$2" -w${kc} > "$3" 2>/dev/null; }
lectern_kc_fits() { lectern_v=$(cat "$1" 2>/dev/null) || return 1; case $lectern_v in (''|*[!A-Za-z0-9+/=:._-]*) return 1 ;; esac; [ "\${#lectern_v}" -le ${KEYCHAIN_VALUE_MAX} ]; }
lectern_kc_write() {
 lectern_kc_fits "$3" || return 2
 printf 'add-generic-password -U -s "%s" -a "%s" -w %s%s\\n' "$1" "$2" "$lectern_v" ${q(kcLine)} | security -i >/dev/null 2>&1
 lectern_w=$(security find-generic-password -s "$1" -a "$2" -w${kc} 2>/dev/null)
 [ "$lectern_w" = "$lectern_v" ]
}
lectern_kc_del() { security delete-generic-password -s "$1" -a "$2"${kc} >/dev/null 2>&1; }
lectern_dir() {
 for lectern_d in "$HOME/.lectern" "$HOME/.lectern/accounts" "$V" \${1:+"$V/$1"}; do
  if [ -L "$lectern_d" ]; then lectern_field error symlink; return 1; fi
  [ -d "$lectern_d" ] || mkdir "$lectern_d" 2>/dev/null || { lectern_field error mkdir; return 1; }
  [ -O "$lectern_d" ] || { lectern_field error owner; return 1; }
  chmod 700 "$lectern_d" 2>/dev/null
 done
}
`;
}

/** The JSON-RPC that reads who Codex is signed in as (app-server on stdio: initialize, initialized, account/read without
 * a token refresh). No session starts and no model is asked. */
export const CODEX_ACCOUNT_REQUESTS = [
  { id: 1, method: 'initialize', params: { clientInfo: { name: 'lectern', title: 'Lectern', version: '1' } } },
  { method: 'initialized' }, { id: 2, method: 'account/read', params: {} },
].map(request => JSON.stringify(request));

/** `lectern_who`: how the CLI is signed in (`route`) and, with an account, who: Codex prints only account/read's
 * `account` object (type, email, planType, workspaceName) and whether the workspace was found (`routing`); Antigravity
 * the email of "Signed in as …". A gateway, ADC or API key is named, never its address or key. */
function whoScript(cli: AccountCli): string {
  if (cli === 'codex') return `lectern_who() {
 command -v "$lectern_cmd" >/dev/null 2>&1 || { lectern_field route missing; return 0; }
 lectern_field store "$lectern_store"
 lectern_provider=$(lectern_top model_provider)
 lectern_s=$(cd "$HOME" 2>/dev/null; lectern_bounded 30 "$lectern_cmd" login status </dev/null 2>&1 | head -n 1)
 case \${lectern_provider:-openai} in (openai) ;; (*) lectern_field route custom; return 0 ;; esac
 case $lectern_s in
  ('Logged in using ChatGPT'*) ;;
  ('API key configured'*) lectern_field route apikey; return 0 ;;
  ('Not logged in'*) lectern_field route signed-out; return 0 ;;
  (*) lectern_field route other; return 0 ;;
 esac
 lectern_t=$(mktemp -d "\${TMPDIR:-/tmp}/lectern-account.XXXXXX") || { lectern_field route unknown; return 0; }
 : > "$lectern_t/out"
 { printf '%s\\n' ${CODEX_ACCOUNT_REQUESTS.map(line => q(line)).join(' ')}
  lectern_n=0
  while [ "$lectern_n" -lt 200 ] && ! grep -Eq '"id":2[,}]' "$lectern_t/out"; do sleep 0.1; lectern_n=$((lectern_n + 1)); done
 } | (cd "$HOME" 2>/dev/null || cd /; CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED=1 "$lectern_cmd" app-server) > "$lectern_t/out" 2>/dev/null
 lectern_a=$(grep -E '"id":2[,}]' "$lectern_t/out" | head -n 1)
 rm -rf "$lectern_t"
 lectern_acct=$(printf '%s' "$lectern_a" | sed -n 's/.*"account":\\({[^}]*}\\).*/\\1/p')
 case $lectern_acct in
  (*'"type":"chatgpt"'*) lectern_field route account; lectern_field account "$lectern_acct"
   case $lectern_a in (*'"workspaceRouting":{'*) lectern_field routing 1 ;; esac ;;
  (*) lectern_field route unverified
   lectern_field verify "$(printf '%s' "$lectern_a" | sed -n 's/.*"error":{.*"message":"\\([^"]*\\)".*/\\1/p' | cut -c 1-200)" ;;
 esac
}
`;
  return `lectern_who() {
 command -v "$lectern_cmd" >/dev/null 2>&1 || { lectern_field route missing; return 0; }
 case "\${AGY_LLM_GATEWAY_URL:-}" in ('') ;; (*) lectern_field route gateway; return 0 ;; esac
 case "\${AGY_ADC_AUTH:-}" in (''|0|false|FALSE|False) ;; (*) lectern_field route adc; return 0 ;; esac
 lectern_s=$(cd "$HOME" 2>/dev/null; lectern_bounded 40 "$lectern_cmd" login --status </dev/null 2>&1 | grep -E '^(Signed in|Error:)' | tail -n 1)
 case $lectern_s in
  ('Signed in via Enterprise LLM Gateway'*) lectern_field route gateway ;;
  ('Signed in via Gemini API key'*) lectern_field route apikey ;;
  ('Signed in as '*) lectern_e=\${lectern_s#'Signed in as '}; lectern_e=\${lectern_e%% *}; lectern_e=\${lectern_e%.}
   lectern_field route account; lectern_field email "$lectern_e" ;;
  ('Signed in'*) lectern_field route other ;;
  ('Error: not signed in ('*) lectern_field route unverified; lectern_field verify rejected ;;
  ('Error: not signed in'*) lectern_field route signed-out ;;
  ('Error: could not verify'*) lectern_field route unverified
   case $lectern_s in (*invalid_grant*|*' 400 '*|*' 401 '*|*nauthorized*|*revoked*|*expired*) lectern_field verify rejected ;; (*) lectern_field verify network ;; esac ;;
  (*) lectern_field route unknown ;;
 esac
}
`;
}

/** The store's variables and the per-item keychain code (`body` with SVC, ACCT, FILE put in). */
function items(cli: AccountCli, body: (svc: string, acct: string, file: string) => string): string {
  return STORES[cli].items.map(item => body(q(item.service), item.account.startsWith('"') ? item.account : q(item.account), q(item.file))).join('\n');
}
const diskEntries = (cli: AccountCli) => [...STORES[cli].files, ...STORES[cli].markers];
const slotFiles = (cli: AccountCli) => [...STORES[cli].files.map(entry => entry.file), ...STORES[cli].items.map(item => item.file)].map(q).join(' ');
const allSlotFiles = (cli: AccountCli) => [...diskEntries(cli).map(entry => entry.file), ...STORES[cli].items.map(item => item.file)].map(q).join(' ');

/** The slots (`slot=<name> <1: holds a sign-in>`, `slot_id=<name> <identity JSON>`), the unfinished step's marker
 * (`pending=<switch|login> <from> <to>`), and where the CLI's own sign-in is (`active=…`, `item=<file>` per keychain item). */
function listing(cli: AccountCli): string {
  return `lectern_field stamp "$(${credentialStampScript(cli)})"
lectern_active_state=absent
${STORES[cli].files.map(entry => `[ -e ${entry.active} ] && lectern_active_state=present`).join('\n')}
${diskEntries(cli).map(entry => `[ -L ${entry.active} ] && lectern_active_state=symlink`).join('\n')}
lectern_field active "$lectern_active_state"
if [ "$lectern_kc_on" = 1 ]; then
${items(cli, (svc, acct, file) => ` lectern_kc_has ${svc} ${acct} && lectern_field item ${file}`)}
fi
if [ -d "$V" ] && [ ! -L "$V" ]; then
 for lectern_d in "$V"/*; do
  [ -d "$lectern_d" ] && [ ! -L "$lectern_d" ] || continue
  lectern_n=\${lectern_d##*/}
  case $lectern_n in (*[!0-9a-f]*|'') continue ;; esac
  lectern_h=0
  for lectern_f in ${slotFiles(cli)}; do [ -f "$lectern_d/$lectern_f" ] && lectern_h=1; done
  lectern_field slot "$lectern_n $lectern_h"
  [ -f "$lectern_d/id" ] && lectern_field slot_id "$lectern_n $(head -n 1 "$lectern_d/id" | cut -c 1-1000)"
 done
 [ -f "$V/.pending" ] && lectern_field pending "$(head -n 1 "$V/.pending" | cut -c 1-200)"
fi
`;
}

const end = `printf 'end\\n'\n`;
const stop = `{ printf 'end\\n'; exit 0; }`;
const checkSlot = (slot: string) => { if (!SLOT.test(slot)) throw new Error(`Not an account slot: ${slot}`); return slot; };

/** Who the CLI is signed in as on the machine, and what Lectern keeps there for it. */
export function accountStatusScript(options: AccountScriptOptions): string {
  return `${prelude(options)}${whoScript(options.cli)}lectern_who\n${listing(options.cli)}${end}`;
}

/**
 * Move the machine's sign-in into `slot` (the account it belongs to, `id` its identity JSON), leaving the marker
 * `<kind> <slot> <to>`. `kind` "login": the machine is to sign in anew, so keychain items are deleted too; "switch":
 * they stay (their value is replaced in place next, keeping their access list). Then, when nothing of it should be
 * left, the CLI must say it is signed out: a sign-in kept somewhere else (a Linux keyring) is put back and refused
 * (`error=still-signed-in`). Prints `moved=0|1`.
 */
export function accountStashScript(options: AccountScriptOptions, step: { slot: string; id: string; kind: 'switch' | 'login'; to?: string }): string {
  const { cli } = options, slot = checkSlot(step.slot), to = step.to ? checkSlot(step.to) : '-';
  if (/[\r\n]/.test(step.id)) throw new Error('An identity is one line');
  const all = diskEntries(cli);
  const restoreDisk = (indent: string) => all.map(entry => `${indent}[ -f "$V/${slot}/${entry.file}" ] && [ ! -e ${entry.active} ] && mv "$V/${slot}/${entry.file}" ${entry.active}`).join('\n');
  const moveDisk = (entry: { active: string; file: string }, credential: boolean) => `rm -f "$V/${slot}/${entry.file}"
if [ -e ${entry.active} ]; then
 if mv ${entry.active} "$V/${slot}/${entry.file}"; then chmod 600 "$V/${slot}/${entry.file}"${credential ? '; lectern_moved=1' : ''}
 else
${restoreDisk('  ')}
  rm -f "$V/.pending"; lectern_field error move; ${stop}
 fi
fi`;
  return `${prelude(options)}${whoScript(cli)}lectern_dir ${slot} || ${stop}
${all.map(entry => `if [ -L ${entry.active} ]; then lectern_field error symlink; ${stop}; fi`).join('\n')}
printf '%s\\n' ${q(`${step.kind} ${slot} ${to}`)} > "$V/.pending"
printf '%s\\n' ${q(step.id)} > "$V/${slot}/id"
lectern_moved=0 lectern_kc=0
${STORES[cli].files.map(entry => moveDisk(entry, true)).join('\n')}
${STORES[cli].markers.map(entry => moveDisk(entry, false)).join('\n')}
if [ "$lectern_kc_on" = 1 ]; then
${items(cli, (svc, acct, file) => ` rm -f "$V/${slot}/"${file}
 if lectern_kc_has ${svc} ${acct}; then
  if lectern_kc_read ${svc} ${acct} "$V/${slot}/"${file}; then chmod 600 "$V/${slot}/"${file}; lectern_moved=1; lectern_kc=1
  else rm -f "$V/${slot}/"${file}; lectern_field error keychain; fi
 fi`)}
 if [ ${q(step.kind)} = login ]; then
  # Signing out deletes the items: only when each value can be written back later (lectern_kc_fits), else none is.
  lectern_safe=1
${items(cli, (_svc, _acct, file) => `  [ -f "$V/${slot}/"${file} ] && { lectern_kc_fits "$V/${slot}/"${file} || lectern_safe=0; }`)}
  if [ "$lectern_safe" = 0 ]; then
${restoreDisk('   ')}
${items(cli, (_svc, _acct, file) => `   rm -f "$V/${slot}/"${file}`)}
   rm -f "$V/.pending"; lectern_field error keychain-value; ${stop}
  fi
${items(cli, (svc, acct, file) => `  [ -f "$V/${slot}/"${file} ] && lectern_kc_del ${svc} ${acct}`)}
 fi
fi
lectern_field moved "$lectern_moved"
if [ ${q(step.kind)} = login ] || [ "$lectern_kc" = 0 ]; then
 lectern_r=$(lectern_who | sed -n 's/^route=//p')
 case $lectern_r in
  (signed-out|missing) ;;
  (*)
${restoreDisk('   ')}
   if [ "$lectern_kc_on" = 1 ]; then
${items(cli, (svc, acct, file) => `    [ -f "$V/${slot}/"${file} ] && lectern_kc_write ${svc} ${acct} "$V/${slot}/"${file} && rm -f "$V/${slot}/"${file}`)}
   fi
   rm -f "$V/.pending"; lectern_field error still-signed-in; lectern_field after "$lectern_r" ;;
 esac
fi
${end}`;
}

/** Move `slot`'s sign-in to where the CLI keeps it (the machine must have none there now: `error=occupied`). */
export function accountPlaceScript(options: AccountScriptOptions, slotName: string): string {
  const { cli } = options, slot = checkSlot(slotName), all = diskEntries(cli);
  const placeFile = (entry: { active: string; file: string }) => `if [ -f "$V/${slot}/${entry.file}" ]; then
 mkdir -p "$(dirname ${entry.active})" && mv "$V/${slot}/${entry.file}" ${entry.active} && chmod 600 ${entry.active} || { lectern_field error move; ${stop}; }
fi`;
  const placeMarker = (entry: { active: string; file: string }) => `if [ -f "$V/${slot}/${entry.file}" ]; then
 mkdir -p "$(dirname ${entry.active})" && mv "$V/${slot}/${entry.file}" ${entry.active} && chmod 600 ${entry.active} || { lectern_field error move; ${stop}; }
else
 rm -f ${entry.active}
fi`;
  return `${prelude(options)}lectern_dir || ${stop}
lectern_any=0
for lectern_f in ${slotFiles(cli)}; do [ -f "$V/${slot}/$lectern_f" ] && lectern_any=1; done
if [ -L "$V/${slot}" ] || [ "$lectern_any" = 0 ]; then lectern_field error missing-slot; ${stop}; fi
${all.map(entry => `if [ -L ${entry.active} ]; then lectern_field error symlink; ${stop}; fi`).join('\n')}
${STORES[cli].files.map(entry => `if [ -e ${entry.active} ]; then lectern_field error occupied; ${stop}; fi`).join('\n')}
${STORES[cli].files.map(placeFile).join('\n')}
lectern_kc_err=0
if [ "$lectern_kc_on" = 1 ]; then
${items(cli, (svc, acct, item) => ` if [ -f "$V/${slot}/"${item} ]; then lectern_kc_write ${svc} ${acct} "$V/${slot}/"${item} && rm -f "$V/${slot}/"${item} || { lectern_field error keychain; lectern_kc_err=1; }; fi`)}
fi
${STORES[cli].markers.length ? `if [ "$lectern_kc_err" = 0 ]; then\n${STORES[cli].markers.map(placeMarker).join('\n')}\nfi\n` : ''}lectern_field placed 1
${end}`;
}

/** The step is done: the marker goes, and `drop` (a slot whose sign-in is older than the one now in use: the same
 * account signed in again) loses its sign-in. */
export function accountCommitScript(options: AccountScriptOptions, drop?: string): string {
  const files = allSlotFiles(options.cli);
  return `${prelude(options)}[ -L "$V" ] || rm -f "$V/.pending"
${drop ? `[ -d "$V/${checkSlot(drop)}" ] && [ ! -L "$V/${drop}" ] && for lectern_f in ${files}; do rm -f "$V/${drop}/$lectern_f"; done\n` : ''}lectern_field committed 1
${end}`;
}

/** Remove the sign-in the CLI has now (a new sign-in the user does not keep): its file and keychain items. */
export function accountDiscardScript(options: AccountScriptOptions): string {
  const { cli } = options, all = diskEntries(cli);
  return `${prelude(options)}${all.map(entry => `if [ -L ${entry.active} ]; then lectern_field error symlink; ${stop}; fi`).join('\n')}
${all.map(entry => `rm -f ${entry.active}`).join('\n')}
if [ "$lectern_kc_on" = 1 ]; then
${items(cli, (svc, acct) => ` lectern_kc_has ${svc} ${acct} && lectern_kc_del ${svc} ${acct}`)}
fi
lectern_field discarded 1
${end}`;
}

/** Remove a slot (the account forgotten on that machine). */
export function accountForgetScript(options: AccountScriptOptions, slotName: string): string {
  const slot = checkSlot(slotName);
  return `${prelude(options)}if [ -d "$V/${slot}" ] && [ ! -L "$V/${slot}" ] && [ ! -L "$V" ]; then rm -rf "$V/${slot}"; fi
lectern_field forgotten 1
${end}`;
}

/** The user's processes of the CLI (`proc=<pid>\t<ppid>\t<etime>\t<command line, cut at 400>`), this command's own left
 * out: a terminal's CLI, its background app-server, an editor's extension, the desktop app (Codex.app, Antigravity.app,
 * Linux `antigravity`; its helper processes, `--type=…`, left out). */
const SCAN_AWK = `$1 != me { next }
$2 == self || $3 == self { next }
{ args = $0
  sub(/^[ \\t]*[^ \\t]+[ \\t]+[^ \\t]+[ \\t]+[^ \\t]+[ \\t]+[^ \\t]+[ \\t]+/, "", args)
  if (args ~ / --type=/) next
  base = $5; sub(/.*\\//, "", base); next1 = $6; sub(/.*\\//, "", next1)
  hit = 0
  if (cli == "codex") {
    if (base == "codex" || (base ~ /^node(js)?$/ && (next1 == "codex" || next1 == "codex.js")) || args ~ /\\/Codex\\.app\\/Contents\\/MacOS\\//) hit = 1
  } else if (base == "agy" || base == "antigravity" || args ~ /\\/Antigravity\\.app\\/Contents\\/MacOS\\//) hit = 1
  if (hit) printf "proc=%s\\t%s\\t%s\\t%s\\n", $2, $3, $4, substr(args, 1, 400) }`;

export function accountScanScript(options: AccountScriptOptions): string {
  return `${prelude(options)}lectern_field home "$HOME"
ps -A -ww -o uid= -o pid= -o ppid= -o etime= -o args= 2>/dev/null | LC_ALL=C awk -v me="$(id -u)" -v self="$$" -v cli=${options.cli} ${q(SCAN_AWK)}
${end}`;
}

/** A command's reply: its fields (each key's values in order), or an Error when it is not a complete reply. */
export function parseAccountReply(output: string): Map<string, string[]> {
  const lines = output.split('\n').map(line => line.replace(/\r$/, ''));
  const start = lines.indexOf(ACCOUNT_HEADER), last = lines.lastIndexOf('end');
  if (start < 0 || last < start) throw new Error('The account command returned an incomplete reply');
  const fields = new Map<string, string[]>();
  for (const line of lines.slice(start + 1, last)) {
    const at = line.indexOf('=');
    if (at <= 0) continue;
    const key = line.slice(0, at);
    fields.set(key, [...fields.get(key) ?? [], line.slice(at + 1)]);
  }
  return fields;
}

/** ps's etime ([[dd-]hh:]mm:ss) in seconds. */
export function elapsedSeconds(etime: string): number | undefined {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(etime.trim());
  if (!match) return undefined;
  const [, days = '0', hours = '0', minutes, seconds] = match;
  return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds);
}

/** Where each CLI keeps its primary sign-in file (shell expressions). */
export const CREDENTIAL_FILES: Record<AccountCli, string> = {
  codex: STORES.codex.files[0].active.replace('$lectern_home', '${CODEX_HOME:-$HOME/.codex}'),
  agy: STORES.agy.files[0].active,
};
const statFile = (file: string) => `if [ -e ${file} ]; then stat -c '%i:%s:%Y' ${file} 2>/dev/null || stat -f '%i:%z:%m' ${file} 2>/dev/null || printf present; else printf absent; fi`;
/** The sign-in file's fingerprint (`inode:size:mtime`, `absent` without one; `u:` prefix when agy's unified-session
 * marker is present), as one shell command printing it. Read in the conversation polls Lectern runs anyway (no command
 * of its own): a changed fingerprint means the machine's account may have changed. */
export function credentialStampScript(cli: AccountCli): string {
  if (cli === 'agy') {
    const marker = STORES.agy.markers[0].active, unified = STORES.agy.files[1].active, legacy = STORES.agy.files[0].active;
    return `if [ -e ${marker} ]; then printf 'u:'; ${statFile(unified)}; else ${statFile(legacy)}; fi`;
  }
  return statFile(CREDENTIAL_FILES[cli]);
}
/** Parse a fingerprint as printed (a line). */
export const parseCredentialStamp = (text: string): string | undefined => /^(?:u:)?(?:\d+:\d+:\d+|absent|present)$/.test(text.trim()) ? text.trim() : undefined;
