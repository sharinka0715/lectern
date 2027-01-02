import type { ExecutionMode, ExecutionModeObservation } from '../core/session-telemetry';
import { executionModeLabels } from '../shared/execution-mode';
import { t } from '../shared/i18n';
import type { AgyQuotaGroup, NativeStatusLineObservation, SubscriptionWindow } from '../shared/types';
import { agyCompactThreshold } from '../shared/compact-threshold';
import type { EffortLevel } from '../shared/model-catalog';
import { agyModelFamily } from './models';
import { quoteShell as q } from '../backend/transport';

/**
 * agy hands a custom status line command a JSON object on stdin, much like Claude Code: the
 * conversation id (as soon as the process starts, and a new one after /clear), the model, the
 * context window and agent_state. Lectern starts agy with `--settings` naming a command that keeps
 * the latest object, base64-encoded, in a tmux option of its own pane; the session poll reads it.
 * The user's settings.json is not touched, and agy processes Lectern did not start are not affected.
 */
const slimThreshold = 24 * 1024;
const limit = 192 * 1024;
const maxInput = 2 * 1024 * 1024;
export const agyStatusEncodedLimit = Math.ceil(limit / 3) * 4;
const encodedLimit = agyStatusEncodedLimit;
export const agyLaunchMarker = '@lectern_agy_launch';
const samplePrefix = '@lectern_agy_status_';
const noncePattern = /^[0-9a-f]{32}$/;
const CONVERSATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const statusFields = ['product', 'conversation_id', 'conversation_title', 'cwd', 'model', 'version', 'context_window',
  'agent_state', 'tool_confirmation_pending', 'pending_input_count', 'cycle_mode', 'plan_tier', 'quota'] as const;

/** Shell run before `exec agy` in the pane (marks the pane and the process), and the --settings value. */
export function agyStatusLineLaunch(nonce: string, tmuxVersion: string) {
  if (!noncePattern.test(nonce)) throw new Error('Invalid status line registration');
  const option = samplePrefix + nonce;
  // Starting in 3.1, source-file reads the invoking client's stdin as "-"; keep JSON out of process arguments.
  const version = /^tmux (\d+)\.(\d+)[a-z]?$/.exec(tmuxVersion);
  const stdinSource = version && (+version[1] > 3 || (+version[1] === 3 && +version[2] >= 1));
  const publish = stdinSource ? 'status_record | tmux source-file -' : `umask 077
    tmp=$(mktemp /tmp/lectern-status.XXXXXXXXXX) || exit 0
    trap 'rm -f "$tmp"' EXIT
    trap 'exit 0' HUP INT TERM
    status_record > "$tmp" && tmux source-file "$tmp"`;
  // agy 1.6.1+ copies every subagent's full prompt into `subagents[].role`, which can push the status JSON far past
  // 24 KiB. Keep the zero-overhead path for normal payloads; when larger, project only the fields decodeAgyStatus reads.
  const jqFilter = `if type=="object" then {${statusFields.join(',')}}|with_entries(select(.value!=null)) else empty end`;
  const pyKeys = statusFields.map(k => `"${k}"`).join(',');
  const pyFilter = `import json,sys;d=json.loads(sys.stdin.buffer.read().decode("utf-8"));isinstance(d,dict) and print(json.dumps({k:d[k] for k in (${pyKeys}) if k in d and d[k] is not None},separators=(",",":")))`;
  const nodeFilter = `const fs=require("fs"),d=JSON.parse(fs.readFileSync(0,"utf8"));if(d&&typeof d==="object"&&!Array.isArray(d)){const o={};for(const k of[${pyKeys}])if(d[k]!=null)o[k]=d[k];process.stdout.write(JSON.stringify(o))}`;
  const command = `(
    export LC_ALL=C
    pane=\${TMUX_PANE:-}
    case "$pane" in (%*) ;; (*) exit 0;; esac
    case "\${pane#%}" in (''|*[!0-9]*) exit 0;; esac
    raw=$(head -c ${maxInput + 1})
    if [ "\${#raw}" -gt ${slimThreshold} ]; then
      slim=
      if command -v jq >/dev/null 2>&1; then slim=$(printf '%s' "$raw" | jq -c ${q(jqFilter)} 2>/dev/null); fi
      if [ -z "$slim" ] && command -v python3 >/dev/null 2>&1; then slim=$(printf '%s' "$raw" | python3 -c ${q(pyFilter)} 2>/dev/null); fi
      if [ -z "$slim" ] && command -v node >/dev/null 2>&1; then slim=$(printf '%s' "$raw" | node -e ${q(nodeFilter)} 2>/dev/null); fi
      [ -n "$slim" ] && raw=$slim
    fi
    sample=$(printf '%s' "$raw" | head -c ${limit + 1} | base64 | tr -d '\\r\\n')
    if [ -z "$sample" ] || [ "\${#sample}" -gt ${encodedLimit} ]; then sample=invalid; fi
    status_record() { printf 'set-option -p -t %s ${option} %s\\n' "$pane" "$sample"; }
    ${publish}
  ) >/dev/null 2>&1`;
  const register = `tmux set-option -p -t "$TMUX_PANE" ${agyLaunchMarker} "${nonce},$$"`;
  return { register, settings: JSON.stringify({ statusLine: { type: 'command', command } }) };
}

/** Prints "nonce,pid,<base64 sample>" for a pane Lectern started, else nothing; ends with NUL. */
export function readAgyStatusSample(paneId: string, socket?: string): string {
  if (!/^%\d+$/.test(paneId)) return "printf '\\0'";
  const show = ['tmux', '-u', ...(socket ? ['-L', socket] : []), 'show-options', '-pqv', '-t', paneId].map(q).join(' ');
  return `(
  marker=$(${show} ${agyLaunchMarker} 2>/dev/null | head -c 128)
  nonce=\${marker%%,*}
  case "$nonce" in (''|*[!0-9a-f]*) exit 0;; esac
  [ "\${#nonce}" -eq 32 ] || exit 0
  printf '%s,' "$marker"
  ${show} "${samplePrefix}$nonce" 2>/dev/null | head -c ${encodedLimit + 9}
)
printf '\\0'`;
}

export interface AgyStatus {
  nonce: string;
  /** The process the marker names (agy, exec'd from the launch shell). */
  pid: number;
  /** Empty until agy has a conversation (a resume of an unknown id starts without one). */
  conversationId: string;
  title?: string;
  cwd?: string;
  modelId?: string;
  modelName?: string;
  version?: string;
  contextWindowSize?: number;
  usedPercentage?: number;
  inputTokens?: number;
  /** idle, working, tool_use, authenticating, … */
  state?: string;
  confirmationPending: boolean;
  pendingInputs: number;
  /** A signed-in account's: the model's effort, the permission mode, the plan's quota buckets. */
  effort?: string;
  mode?: string;
  plan?: string;
  quota?: Record<string, { remaining: number; resetsAt?: number }>;
}

function label(value: unknown): string | undefined {
  // eslint-disable-next-line no-control-regex
  return typeof value === 'string' && value.trim() && value.length <= 512 && !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(value) ? value.trim() : undefined;
}
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const percentage = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : undefined;

export function decodeAgyStatus(frame: string): AgyStatus | undefined {
  const [nonce, pid, ...rest] = frame.replace(/\n$/, '').split(',');
  const encoded = rest.join(',');
  if (!noncePattern.test(nonce ?? '') || !/^[1-9]\d*$/.test(pid ?? '')) return;
  if (!encoded || encoded.length > encodedLimit || encoded.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return;
  try {
    const data = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    if (!data || typeof data !== 'object' || data.product !== undefined && data.product !== 'antigravity') return;
    const conversationId = typeof data.conversation_id === 'string' && CONVERSATION.test(data.conversation_id) ? data.conversation_id.toLowerCase() : '';
    const context = data.context_window ?? {}, usage = context.current_usage;
    const input = count(usage?.input_tokens), read = count(usage?.cache_read_input_tokens), write = count(usage?.cache_creation_input_tokens);
    const status: AgyStatus = { nonce, pid: +pid, conversationId, confirmationPending: data.tool_confirmation_pending === true, pendingInputs: count(data.pending_input_count) ?? 0 };
    const set = <K extends keyof AgyStatus>(key: K, value: AgyStatus[K] | undefined) => { if (value !== undefined) status[key] = value; };
    set('title', label(data.conversation_title)); set('cwd', label(data.cwd));
    set('modelId', label(data.model?.id)); set('modelName', label(data.model?.display_name));
    set('version', typeof data.version === 'string' && /^\d+\.\d+\.\d+[\w.+-]{0,24}$/.test(data.version) ? data.version : undefined);
    set('contextWindowSize', count(context.context_window_size) || undefined); set('usedPercentage', percentage(context.used_percentage));
    // agy's own count of the context (used_percentage is it over the window up to 1.5.29, over where agy compacts from
    // 1.5.30; agy 1.5.27 adds each turn to it), not
    // the last request's usage as the model's API reported it, which can differ by thousands of tokens.
    const counted = count(context.total_input_tokens);
    set('inputTokens', counted || (input !== undefined ? input + (read ?? 0) + (write ?? 0) : undefined));
    set('state', label(data.agent_state));
    set('effort', label(data.model?.effort)); set('mode', label(data.cycle_mode)); set('plan', label(data.plan_tier));
    if (data.quota && typeof data.quota === 'object' && !Array.isArray(data.quota)) {
      const quota: NonNullable<AgyStatus['quota']> = {};
      for (const [id, bucket] of Object.entries(data.quota as Record<string, { remaining_fraction?: unknown; reset_time?: unknown; reset_in_seconds?: unknown }>)) {
        if (!bucket || typeof bucket !== 'object' || Array.isArray(bucket)) continue;
        const reset = typeof bucket.reset_time === 'string' ? Date.parse(bucket.reset_time) : NaN;
        const resetIn = typeof bucket.reset_in_seconds === 'number' && Number.isFinite(bucket.reset_in_seconds) ? bucket.reset_in_seconds : NaN;
        const raw = bucket.remaining_fraction;
        // agy 1.6.7 can report remaining_fraction slightly above 1 (e.g. 1.008) when full/refilling, and its Go struct
        // tags remaining_fraction with omitempty so an exhausted bucket (0) omits the field while keeping reset_time/reset_in_seconds.
        const remaining = typeof raw === 'number' && Number.isFinite(raw) ? Math.min(1, Math.max(0, raw))
          : raw === undefined && (reset > 0 || resetIn > 0) ? 0 : undefined;
        if (/^[\w-]{1,40}$/.test(id) && remaining !== undefined) quota[id] = { remaining, ...(reset > 0 && { resetsAt: Math.floor(reset / 1000) }) };
      }
      if (Object.keys(quota).length) status.quota = quota;
    }
    return status;
  } catch { return; }
}

/** The native activity the controller already knows from Claude Code's session records. */
export function agyNativeActivity(status: AgyStatus | undefined): { status?: 'idle' | 'busy' | 'waiting'; waitingFor?: string } {
  if (!status?.state) return {};
  if (status.confirmationPending) return { status: 'waiting', waitingFor: 'permission prompt' };
  if (status.state === 'idle') return { status: 'idle' };
  return { status: 'busy' };
}

/** The quota group of a model, as `agy usage` lists them: "Claude and GPT models" ("3p"), else "Gemini Models", which
 * has the Orchestrator models too ("Orchestrator (Neon)"). */
export function agyQuotaGroup(model: string): AgyQuotaGroup {
  return /^(?:Claude|GPT)\b/u.test(model) ? '3p' : 'gemini';
}
/** agy's buckets are "<group>-5h" and "<group>-weekly", each group counted on its own: the current model's group's
 * windows, and every group's for the hover card. Shares keep their precision (the status bar rounds them). */
function quotaWindows(status: AgyStatus): Pick<NativeStatusLineObservation, 'fiveHour' | 'sevenDay' | 'agyQuota'> {
  if (!status.quota) return {};
  const window = (bucket?: { remaining: number; resetsAt?: number }): SubscriptionWindow | undefined =>
    bucket && { usedPercentage: (1 - bucket.remaining) * 100, ...(bucket.resetsAt && { resetsAt: bucket.resetsAt }) };
  const groups: NonNullable<NativeStatusLineObservation['agyQuota']>['groups'] = {};
  for (const group of ['gemini', '3p'] as const) {
    const fiveHour = window(status.quota[`${group}-5h`]), sevenDay = window(status.quota[`${group}-weekly`]);
    if (fiveHour || sevenDay) groups[group] = { ...(fiveHour && { fiveHour }), ...(sevenDay && { sevenDay }) };
  }
  const current = agyQuotaGroup(status.modelName ?? status.modelId ?? '');
  if (!Object.keys(groups).length) return {};
  return { ...groups[current], agyQuota: { current, groups } };
}
/** The status line observation Lectern shows for Claude Code (model, effort, context window, quota), and where agy
 * compacts (`compactOverride`: AGY_CLI_AUTO_COMPACT_OVERRIDE in its environment; `cachedCompactThreshold`: last
 * dynamically observed threshold for this model on this target, for 0% / 100%-clamped samples). */
export function agyStatusObservation(status: AgyStatus, compactOverride?: string, cachedCompactThreshold?: number): NativeStatusLineObservation | undefined {
  if (!status.conversationId || !status.modelId) return;
  const family = status.modelName ? agyModelFamily(status.modelName) : undefined;
  const compactThreshold = agyCompactThreshold(`${status.modelId} ${status.modelName ?? ''}`, status.contextWindowSize, compactOverride, {
    version: status.version,
    inputTokens: status.inputTokens,
    usedPercentage: status.usedPercentage,
    cachedTokens: cachedCompactThreshold,
  });
  return { sessionId: status.conversationId, modelId: status.modelId, ...quotaWindows(status), ...(status.effort && { effort: status.effort }),
    ...(status.modelName && { modelName: status.modelName }), ...(family && { modelFamily: family }), ...(status.version && { version: status.version }),
    ...(status.contextWindowSize && { contextWindowSize: status.contextWindowSize }),
    ...(status.usedPercentage !== undefined && { usedPercentage: status.usedPercentage }),
    ...(status.inputTokens !== undefined && { inputTokens: status.inputTokens }), compactThreshold };
}

/** Through an enterprise model gateway agy names the model by its default variant ("Gemini 4 Carbon (Medium)") at
 * whatever level it runs, and reports no effort: the model without that suffix, plus how Lectern started it. */
export function agyGatewayObservation(line: NativeStatusLineObservation, launch: { model?: string; effort?: EffortLevel }): NativeStatusLineObservation {
  const { effort: _reported, ...rest } = line;
  const name = line.modelFamily ?? line.modelName;
  return { ...rest, ...(name && { modelName: name }), ...(name && line.modelId === line.modelName && { modelId: name }),
    agyGateway: { ...(launch.model && { model: launch.model }), ...(launch.effort && { effort: launch.effort }) } };
}

const agyModes: Record<string, Exclude<ExecutionMode, 'other'>> = { auto: 'auto', plan: 'plan', acceptedits: 'acceptEdits', default: 'default',
  bypass: 'bypassPermissions', bypasspermissions: 'bypassPermissions' };
/** agy's permission mode (cycle_mode; shift+tab goes auto → plan → default → accept-edits) under Claude Code's names, as
 * Lectern's mode badge shows Claude Code's. agy 1.5.27 leaves cycle_mode out in its default mode (it asks before tools),
 * but also from some samples in other modes (while it signs in, and its first idle one after: "idle" with no cycle_mode,
 * then "idle"/"auto", with "Auto mode: …" in the box all along). Without it the empty box's grey hint says which mode
 * (`screen`), a box showing nothing is the default mode, and any other box says nothing (undefined: the last mode seen
 * stays). --dangerously-skip-permissions is no mode of agy's (cycle_mode goes on as before): when Lectern started it so
 * (`bypass`) tools run without asking, and only plan mode still holds back. A mode Lectern doesn't know keeps agy's word. */
export function agyExecutionMode(status: AgyStatus | undefined, bypass = false,
  screen?: { composer?: { modeHint?: string; bare?: boolean } }): ExecutionModeObservation | undefined {
  if (!status?.state) return;
  const box = screen?.composer;
  const reported = status.mode ?? (/^(?:initializing|authenticating)$/.test(status.state) ? undefined : box?.modeHint ?? (box?.bare ? 'default' : undefined));
  if (reported === undefined) return;
  const key = reported.toLowerCase().replace(/[^a-z]/g, '');
  const known = Object.hasOwn(agyModes, key) ? agyModes[key] : undefined;
  const mode = bypass && known !== 'plan' ? 'bypassPermissions' : known;
  const evidence = `${status.mode === undefined ? `no cycle_mode, the box ${box?.modeHint ? `hints ${box.modeHint}` : 'shows nothing'}` : `cycle_mode=${status.mode}`}${bypass ? ', --dangerously-skip-permissions' : ''}`;
  return mode ? { mode, label: t(executionModeLabels[mode]), source: 'native-footer', evidence }
    : { mode: 'other', label: reported, source: 'native-footer', evidence };
}
