// A loopback stand-in for the model backends a real Codex CLI (0.177.3) talks to, so it runs with no model:
// - a custom provider's Responses API (`[model_providers.fake] base_url = "http://127.0.0.1:<port>/v1"`, wire_api
//   "responses"): POST /v1/responses streams scripted SSE. Codex never asks a custom provider for /models: its
//   catalog is model_catalog_json (sandbox.mjs writes `fake.models` there);
// - the ChatGPT subscription backend (the built-in openai provider signed in with ChatGPT), reached as
//   https://chatgpt.com through this server as the HTTPS proxy (`tls`): inference at /backend-api/codex/responses
//   (WebSocket first: answered 426, Codex then uses HTTP), the catalog at /backend-api/codex/models, the workspace
//   check, the quota at /backend-api/wham/usage, plugins and the apps MCP server. Request bodies there are zstd.
// Every /responses answer also carries the quota as x-codex-* headers (any provider reads them).
// Replies are scripted by a `cx:<plan>` marker in the newest user message that has one (a typed prompt, or the
// message a subagent was spawned with). A plan is a list of steps, one per model request in that turn; the step
// comes back from the call ids the fake issued (`cx_<plan>_<step>_<n>`), so a retried request gets the same step.
// Without a marker the reply is `REPLY to: <prompt>`; Codex's compaction prompt gets a fixed summary, its
// thread-title request `{"title":"Fake title"}` (plans '@compact', '@title' override them).
// The server is also the sandbox's HTTP(S) proxy: CONNECT (other than to `tls.hosts`) and absolute-URI requests are
// refused (403) and recorded in `external`; unknown paths get 404 and are recorded in `unknown`.
// No dependencies (Node >= 22.15 for zlib.zstdDecompressSync). No real model is ever called.
import { createServer } from 'node:http';
import { TLSSocket } from 'node:tls';
import { appendFileSync, rmSync } from 'node:fs';
import zlib from 'node:zlib';
import { codexCertificates, fakeJwt } from './sandbox.mjs';

export const MARKER = /\bcx:([a-z0-9][a-z0-9-]*)/g;
/** Classic tools (exec_command, apply_patch, multi_agent_v1.*): the default model. */
export const FAKE_MODEL = 'gpt-fake';
/** A second classic model to switch to (/model), with fewer efforts and a smaller window. */
export const OTHER_MODEL = 'gpt-fake-mini';
/** Code mode (tool_mode code_mode_only, multi-agent v2), as Codex's own current models: the one freeform `exec` tool
 * runs JavaScript that calls the nested tools (`await tools.exec_command({ cmd })`). */
export const CODE_MODEL = 'gpt-fake-code';
const COMPACT_PROMPT = 'You are performing a CONTEXT CHECKPOINT COMPACTION';
const TITLE_PROMPT = 'Generate a concise, single-line task title';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** One catalog entry (ModelInfo, codex-rs/protocol/src/openai_models.rs:425): every field without a serde default,
 * plus base_instructions (an entry without instructions is rejected, openai_models.rs:1101). `codeMode`: tool_mode
 * code_mode_only and multi_agent_version v2 (models-manager/models.json gives both to its current models). */
export function modelInfo({ slug, displayName = slug, contextWindow = 200_000, autoCompact = null, priority = 1,
  efforts = ['low', 'medium', 'high'], defaultEffort = 'medium', codeMode = false, extra = {} } = {}) {
  return {
    slug, display_name: displayName, description: `Fake model ${slug}`, base_instructions: 'You are a fake model for tests.',
    default_reasoning_level: defaultEffort,
    supported_reasoning_levels: efforts.map(effort => ({ effort, description: `${effort} effort` })),
    shell_type: 'shell_command', visibility: 'list', supported_in_api: true, priority,
    availability_nux: null, upgrade: null, support_verbosity: false, default_verbosity: null,
    apply_patch_tool_type: 'freeform', truncation_policy: { mode: 'tokens', limit: 10_000 },
    context_window: contextWindow, max_context_window: contextWindow, auto_compact_token_limit: autoCompact,
    experimental_supported_tools: [], input_modalities: ['text', 'image'], supports_parallel_tool_calls: true,
    supports_reasoning_summaries: true, default_reasoning_summary: 'auto', prefer_websockets: false,
    ...(codeMode && { tool_mode: 'code_mode_only', multi_agent_version: 'v2' }),
    ...extra,
  };
}
export const MODELS = [
  modelInfo({ slug: FAKE_MODEL, displayName: 'Fake Model', priority: 1 }),
  modelInfo({ slug: OTHER_MODEL, displayName: 'Fake Mini', contextWindow: 100_000, efforts: ['low', 'medium'], defaultEffort: 'low', priority: 2 }),
  modelInfo({ slug: CODE_MODEL, displayName: 'Fake Code', contextWindow: 272_000, efforts: ['low', 'medium', 'high', 'xhigh'], priority: 3, codeMode: true }),
];

// ---- The Responses SSE stream, as codex-api/src/sse/responses.rs:403 reads it ----
/** One SSE frame: `event: <type>` + `data: <json>` (core/tests/common/responses.rs:795 builds the same). */
export const frame = event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
/** response.completed's usage (ResponseCompletedUsage, sse/responses.rs:121: all five integers or the whole event
 * fails to parse). The context Codex shows is the newest reply's input + output. */
export const usageOf = ({ input = 1200, cached = 0, output = 20, reasoning = 0, total } = {}) => ({
  input_tokens: input, input_tokens_details: { cached_tokens: cached }, output_tokens: output,
  output_tokens_details: { reasoning_tokens: reasoning }, total_tokens: total ?? input + output,
});
export const ev = {
  created: id => ({ type: 'response.created', response: { id, status: 'in_progress' } }),
  added: (item, index) => ({ type: 'response.output_item.added', output_index: index, item }),
  done: (item, index) => ({ type: 'response.output_item.done', output_index: index, item }),
  textDelta: (itemId, delta, index = 0) => ({ type: 'response.output_text.delta', item_id: itemId, output_index: index, content_index: 0, delta }),
  summaryPart: (itemId, index) => ({ type: 'response.reasoning_summary_part.added', item_id: itemId, summary_index: index }),
  summaryDelta: (itemId, index, delta) => ({ type: 'response.reasoning_summary_text.delta', item_id: itemId, summary_index: index, delta }),
  summaryDone: (itemId, index, text) => ({ type: 'response.reasoning_summary_text.done', item_id: itemId, summary_index: index, text }),
  inputDelta: (itemId, delta) => ({ type: 'response.custom_tool_call_input.delta', item_id: itemId, delta }),
  // end_turn false makes Codex sample again without a tool call (core/src/session/turn.rs:4021).
  completed: (id, usage, endTurn) => ({ type: 'response.completed', response: { id, status: 'completed', usage: usageOf(usage), ...(endTurn !== undefined && { end_turn: endTurn }) } }),
  failed: (id, code, message) => ({ type: 'response.failed', response: { id, status: 'failed', error: { code, message } } }),
  incomplete: (id, reason) => ({ type: 'response.incomplete', response: { id, status: 'incomplete', incomplete_details: { reason } } }),
  error: (code, message) => ({ type: 'error', error: { type: code, code, message } }),
};
/** Output items (ResponseItem, codex-rs/protocol/src/models.rs:1147; `type` is the snake_case variant name). */
export const item = {
  message: (id, text, phase) => ({ type: 'message', id, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }], ...(phase && { phase }) }),
  reasoning: (id, summary) => ({ type: 'reasoning', id, summary: summary.map(text => ({ type: 'summary_text', text })), encrypted_content: null }),
  // `arguments` is a JSON string, not an object (models.rs:1239); namespaced tools carry `namespace`.
  functionCall: (id, callId, name, args, namespace) => ({ type: 'function_call', id, call_id: callId, name, arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}), status: 'completed', ...(namespace && { namespace }) }),
  customCall: (id, callId, name, input) => ({ type: 'custom_tool_call', id, call_id: callId, name, input, status: 'completed' }),
  // Remote compaction (the built-in openai provider, `compaction_trigger` in the input): exactly one of these, opaque
  // to Codex, is the new history (core/src/compact_remote_v2.rs:568).
  compaction: (id, encrypted) => ({ type: 'compaction', id, encrypted_content: encrypted }),
};

// ---- Tool calls a step can make ----
/** Builders for a step's `calls`. Classic models (FAKE_MODEL) get direct tools; code mode (CODE_MODEL) gets `exec`,
 * whose JavaScript calls the nested tools and prints with text(). */
export const call = {
  /** Code mode: an `exec` cell (freeform JavaScript, core/src/tools/code_mode). */
  exec: js => ({ custom: 'exec', input: js }),
  /** Code mode: a shell command inside an `exec` cell, its output printed (`text(r.output)`). */
  execShell: (cmd, args = {}) => ({ custom: 'exec', input: `const r = await tools.exec_command(${JSON.stringify({ cmd, yield_time_ms: 2000, ...args })});\ntext(r.output);` }),
  /** Code mode: apply_patch inside an `exec` cell. */
  execPatch: patch => ({ custom: 'exec', input: `const r = await tools.apply_patch(${JSON.stringify(patch)});\ntext(JSON.stringify(r));` }),
  /** Classic: a shell command (unified exec). `sandbox_permissions: 'require_escalated'` + `justification` asks the
   * user (the approval dialog, with the default on-request policy). */
  shell: (cmd, args = {}) => ({ name: 'exec_command', args: { cmd, yield_time_ms: 2000, ...args } }),
  /** Classic: apply_patch (a freeform tool): `*** Begin Patch` … `*** End Patch`. */
  patch: input => ({ custom: 'apply_patch', input }),
  /** A function tool by name (`namespace` for namespaced ones, e.g. multi_agent_v1, collaboration, goals). */
  fn: (name, args = {}, namespace) => ({ name, args, ...(namespace && { namespace }) }),
  /** Classic subagent (multi_agent_v1.spawn_agent): its conversation picks its plan from `message`'s marker. */
  spawn: (message, args = {}) => ({ namespace: 'multi_agent_v1', name: 'spawn_agent', args: { message, ...args } }),
  /** Classic: wait for subagents (multi_agent_v1.wait_agent); `targets` are agent ids (agentIdOf). */
  wait: (targets, timeoutMs = 30_000) => ({ namespace: 'multi_agent_v1', name: 'wait_agent', args: { targets, timeout_ms: timeoutMs } }),
  /** Code mode subagent (collaboration.spawn_agent, multi-agent v2): `task_name` names it (/root/<task_name>). */
  spawnV2: (taskName, message, args = {}) => ({ namespace: 'collaboration', name: 'spawn_agent', args: { task_name: taskName, message, fork_turns: 'none', ...args } }),
  /** Code mode: wait for any subagent (collaboration.wait_agent). */
  waitV2: (timeoutMs = 30_000) => ({ namespace: 'collaboration', name: 'wait_agent', args: { timeout_ms: timeoutMs } }),
  /** A question card (message_user.request_user_input; Codex 0.177.3 offers it only in Plan mode, else the tool
   * answers "request_user_input is unavailable in Default mode"). */
  ask: questions => ({ namespace: 'message_user', name: 'request_user_input', args: { questions } }),
  /** The task list (needs `[tools.update_plan] enabled = true` in the sandbox's `extra`). */
  plan: (plan, explanation) => ({ name: 'update_plan', args: { plan, ...(explanation && { explanation }) } }),
};

// ---- Reading a /responses request ----
/** The body as text: zstd to the ChatGPT backend (core/src/client.rs:2132), plain JSON to other providers. */
export function decodeBody(buffer, encoding = '') {
  const kind = String(encoding).toLowerCase();
  const raw = kind === 'zstd' ? zlib.zstdDecompressSync(buffer) : kind === 'gzip' ? zlib.gunzipSync(buffer)
    : kind === 'br' ? zlib.brotliDecompressSync(buffer) : kind === 'deflate' ? zlib.inflateSync(buffer) : buffer;
  return raw.toString('utf8');
}
/** Text of a message's content: its input_text / output_text parts (or a plain string). A v2 subagent's task comes as
 * an agent_message whose payload is an `encrypted_content` part: opaque to Codex, so the fake's own text comes back. */
export const textOf = content => typeof content === 'string' ? content
  : Array.isArray(content) ? content.map(part => part?.text ?? (typeof part?.encrypted_content === 'string' ? part.encrypted_content : '')).filter(Boolean).join('\n') : '';
/** The text of the newest tool output in a request (function_call_output / custom_tool_call_output). */
export const lastOutput = body => {
  const output = [...(body?.input ?? [])].reverse().find(entry => /_call_output$/.test(entry?.type ?? ''))?.output;
  return typeof output === 'string' ? output : Array.isArray(output) ? output.map(part => part?.text ?? '').join('') : JSON.stringify(output ?? '');
};
/** The agent id in a spawn_agent output (v1 `agent_id`, v2 `task_name`). */
export const agentIdOf = output => /"(?:agent_id|task_name|id)"\s*:\s*"([^"]+)"/.exec(output)?.[1] ?? output.trim();
const isUser = entry => entry?.type === 'message' && entry.role === 'user';
// User-role messages Codex writes itself (environment context, AGENTS.md, aborted-turn notes): `<tag>` blocks.
const INJECTED = /^\s*<([a-z_]+)>/;
const CALL_ID = /^cx_([a-z0-9-]+)_(\d+)_\d+$/;
/** Where a subagent's task arrives: a user message (v1), or an agent_message from its parent (v2). */
const taskText = entry => isUser(entry) ? textOf(entry.content) : entry?.type === 'agent_message' ? textOf(entry.content) : undefined;

/** The plan of a request: the newest user message (or a v2 subagent's task) with a `cx:` marker, its last marker, and
 * the step: 1 + the newest step named in the fake's own call ids after that message (0 when none). Without any
 * marker: the newest typed text. */
export function locate(input = []) {
  for (let i = input.length - 1; i >= 0; i--) {
    const text = taskText(input[i]);
    if (text === undefined) continue;
    const markers = [...text.matchAll(MARKER)].map(match => match[1]);
    if (!markers.length) continue;
    const name = markers.at(-1);
    const steps = input.slice(i + 1).flatMap(entry => {
      const match = CALL_ID.exec(entry?.call_id ?? '');
      return match && match[1] === name ? [Number(match[2])] : [];
    });
    return { name, index: i, step: steps.length ? Math.max(...steps) + 1 : 0, text };
  }
  const typed = [...input].reverse().find(entry => isUser(entry) && !INJECTED.test(textOf(entry.content)));
  return { text: textOf(typed?.content) };
}

/** What a request is for: 'title' (the TUI's thread title: a JSON schema with `title`, tui/src/app/thread_title.rs:344),
 * 'compact' (local checkpoint compaction: its prompt is the newest user message, prompts/templates/compact/prompt.md;
 * remote compaction v2: a `compaction_trigger` item) or 'main' (a turn of the agent loop, a subagent's included). */
export function kindOf(body) {
  const input = Array.isArray(body?.input) ? body.input : [];
  const last = [...input].reverse().find(isUser);
  if (body?.text?.format?.schema?.properties?.title || (last && textOf(last.content).trimStart().startsWith(TITLE_PROMPT))) return 'title';
  if (last && textOf(last.content).trimStart().startsWith(COMPACT_PROMPT)) return 'compact';
  if (input.some(entry => entry?.type === 'compaction_trigger')) return 'compact';
  return 'main';
}
/** Names of the tools offered: function tools by name, namespaced ones as namespace.name, freeform ones by name; code
 * mode lists them in an `additional_tools` input item instead of `tools`. */
export function toolNames(body) {
  const names = tool => tool?.type === 'namespace' ? (tool.tools ?? []).map(child => `${tool.name}.${child.name ?? child.type}`) : [tool?.name ?? tool?.type];
  const extra = (body?.input ?? []).filter(entry => entry?.type === 'additional_tools')
    .flatMap(entry => Object.entries(entry).flatMap(([key, value]) => Array.isArray(value) ? value.flatMap(tool => names(tool).map(name => key === 'functions' || key === 'tools' ? name : `${key}.${name}`)) : []));
  return [...(body?.tools ?? []).flatMap(names), ...extra];
}

// ---- Answering one request ----
/** Stream one step (see fake-codex.d.mts `CodexStep`). */
async function answer(res, step, { id, callPrefix, chunkMs, headers, gates }) {
  if (step.delayMs) await sleep(step.delayMs);
  if (step.gate) await gates(step.gate);
  if (step.hangMs) { await sleep(step.hangMs); if (!res.destroyed) res.destroy(); return; }
  if (step.status) {
    res.writeHead(step.status, { 'content-type': 'application/json', ...headers, ...step.headers });
    // `body` replaces the envelope, e.g. HTTP 429 { error: { type: 'usage_limit_reached', plan_type, resets_at } }
    // (the ChatGPT usage limit, codex-api/src/api_bridge.rs:235).
    res.end(JSON.stringify(step.body ?? { error: { message: step.message ?? 'fake failure', type: step.type ?? 'server_error', code: step.code ?? null } }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', ...headers, ...step.headers });
  const send = event => { if (!res.destroyed) res.write(frame(event)); };
  const pieces = (text, size = 12) => text.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) ?? [''];
  const pause = async ms => { if (ms) await sleep(ms); };
  let index = 0;
  send(ev.created(id));
  const summaries = step.reasoning === undefined ? [] : [step.reasoning].flat();
  if (summaries.length) {
    const rid = `rs_${id}`;
    send(ev.added(item.reasoning(rid, []), index));
    for (const [n, text] of summaries.entries()) {
      send(ev.summaryPart(rid, n));
      for (const piece of pieces(text)) { await pause(step.reasoningMs ?? chunkMs); send(ev.summaryDelta(rid, n, piece)); }
      send(ev.summaryDone(rid, n, text));
    }
    send(ev.done(item.reasoning(rid, summaries), index++));
  }
  const chunks = step.chunks ?? (step.text !== undefined ? pieces(step.text, 24).map(text => ({ text })) : []);
  if (chunks.length) {
    const mid = `msg_${id}`;
    send(ev.added({ ...item.message(mid, '', step.phase), status: 'in_progress', content: [] }, index));
    for (const chunk of chunks) { if (chunk.gate) await gates(chunk.gate); await pause(chunk.delay ?? chunkMs); send(ev.textDelta(mid, chunk.text, index)); }
    send(ev.done(item.message(mid, chunks.map(chunk => chunk.text).join(''), step.phase), index++));
  }
  if (step.compaction !== undefined) {
    const built = item.compaction(`cmp_${id}`, Buffer.from(String(step.compaction)).toString('base64'));
    send(ev.added(built, index));
    send(ev.done(built, index++));
  }
  for (const [n, made] of (step.calls ?? []).entries()) {
    const callId = `${callPrefix}_${n}`, fid = `fc_${id}_${n}`;
    const built = made.custom ? item.customCall(fid, callId, made.custom, made.input ?? '')
      : item.functionCall(fid, callId, made.name, made.args, made.namespace);
    send(ev.added({ ...built, status: 'in_progress', ...(made.custom ? { input: '' } : { arguments: '' }) }, index));
    if (made.custom) send(ev.inputDelta(fid, built.input));
    send(ev.done(built, index++));
  }
  if (step.drop) { res.destroy(); return; }
  if (step.error) send(ev.error(step.error.code ?? 'server_error', step.error.message ?? 'fake error'));
  else if (step.failed) send(ev.failed(id, step.failed.code ?? 'server_error', step.failed.message ?? 'fake failure'));
  else if (step.incomplete) send(ev.incomplete(id, step.incomplete));
  else send(ev.completed(id, step.usage, step.endTurn));
  res.end();
}

// ---- The quota ----
/** A quota: { plan, primary: { used, windowMinutes, resetsIn }, secondary?: { ... }, credits?: { hasCredits, unlimited,
 * balance }, additional?: [{ name, primary, secondary }] }; `resetsIn` in seconds. As headers on every /responses
 * answer (codex-api/src/rate_limits.rs:58: x-codex-{primary,secondary}-{used-percent,window-minutes,reset-at}, reset-at
 * in unix seconds; x-codex-credits-*): a missing window sends none of its headers. */
export function quotaHeaders(quota) {
  if (!quota) return {};
  const now = Math.floor(Date.now() / 1000), out = {};
  for (const key of ['primary', 'secondary']) {
    const window = quota[key];
    if (!window) continue;
    out[`x-codex-${key}-used-percent`] = String(window.used);
    out[`x-codex-${key}-window-minutes`] = String(window.windowMinutes);
    out[`x-codex-${key}-reset-at`] = String(now + (window.resetsIn ?? 3600));
  }
  if (quota.credits) Object.assign(out, { 'x-codex-credits-has-credits': String(!!quota.credits.hasCredits),
    'x-codex-credits-unlimited': String(!!quota.credits.unlimited), 'x-codex-credits-balance': String(quota.credits.balance ?? '') });
  return out;
}
/** The same quota as GET <chatgpt_base_url>/wham/usage answers it (RateLimitStatusPayload,
 * codex-backend-openapi-models/src/models/rate_limit_status_payload.rs; backend-client/src/client.rs:746). */
export function usagePayload(quota = {}) {
  const now = Math.floor(Date.now() / 1000);
  const window = value => value ? { used_percent: Math.round(value.used), limit_window_seconds: value.windowMinutes * 60,
    reset_after_seconds: value.resetsIn ?? 3600, reset_at: now + (value.resetsIn ?? 3600) } : null;
  const limit = (primary, secondary) => ({ allowed: true, limit_reached: [primary, secondary].some(value => value && value.used >= 100),
    primary_window: window(primary), secondary_window: window(secondary) });
  return {
    plan_type: quota.plan ?? 'plus',
    rate_limit: limit(quota.primary, quota.secondary),
    credits: quota.credits ? { has_credits: !!quota.credits.hasCredits, unlimited: !!quota.credits.unlimited, balance: quota.credits.balance ?? null } : null,
    additional_rate_limits: (quota.additional ?? []).map(extra => ({ limit_name: extra.name, metered_feature: extra.name, rate_limit: limit(extra.primary, extra.secondary) })),
    account_id: 'fake-account', user_id: 'fake-user',
  };
}
/** Quota shapes: `both` a 5-hour and a weekly window (the default), `weekly` only a weekly one (the primary window is
 * 10080 minutes and there is no secondary, as some ChatGPT plans report), `none` no quota at all (no headers;
 * /wham/usage answers 404, /status says "not available for this account"). */
export const QUOTAS = {
  both: { plan: 'plus', primary: { used: 25, windowMinutes: 300, resetsIn: 7200 }, secondary: { used: 40, windowMinutes: 10080, resetsIn: 300000 } },
  weekly: { plan: 'plus', primary: { used: 40, windowMinutes: 10080, resetsIn: 300000 } },
  none: null,
};
export const DEFAULT_QUOTA = QUOTAS.both;

// ---- The server ----
const MODEL_PATH = /\/models$/, RESPONSES_PATH = /\/responses$/, USAGE_PATH = /\/(?:wham|api\/codex)\/usage$/;
/** ChatGPT endpoints Codex 0.177.3 asks for at startup whose 404 has no visible effect (testing.md 3.2): recorded in
 * `others` (absent: true), not `unknown`. */
const ABSENT_PATH = /\/(?:ps\/plugins\/suggested\/[^/]+|wham\/settings\/user|wham\/security-setup|wham\/rate-limit-reset-credits|wham\/statsig\/bootstrap|wham\/workspace-messages)$/;
/** Start the fake on 127.0.0.1 (see fake-codex.d.mts for the options and what it records). `tls: true` makes a
 * throwaway CA (codexCertificates) for the 'chatgpt' sign-in: `fake.ca`, removed by close(). */
export function startFakeCodex({ port = 0, plans = {}, models = MODELS, quota = DEFAULT_QUOTA, usage, chunkMs = 0, tls, logFile, log = () => {}, modelsDelayMs = 0,
  workspaces = {}, rotate = false } = {}) {
  const certs = tls === true ? codexCertificates() : tls || undefined;
  const requests = [], unknown = [], external = [], others = [];
  // Account switching (tests/accounts-*.test.ts): refresh tokens refused from now on, accounts whose workspace check is
  // refused (a revoked sign-in), and how many refreshes were answered (never the tokens themselves).
  const revoked = new Set(), revokedAccounts = new Set(), refreshes = [];
  const gates = new Map(), sockets = new Set();
  const gate = name => {
    if (!gates.has(name)) { let release; const promise = new Promise(resolve => { release = resolve; }); gates.set(name, { promise, release }); }
    return gates.get(name);
  };
  let sequence = 0;
  const record = entry => {
    const full = { at: new Date().toISOString(), ...entry };
    if (logFile) try { appendFileSync(logFile, JSON.stringify(full) + '\n'); } catch { /* best effort */ }
    log(full);
    return full;
  };
  const json = (res, status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(JSON.stringify(body)); };

  /** The step answering a /responses body, and what to record about the request. */
  function choose(body) {
    const kind = kindOf(body);
    const input = Array.isArray(body.input) ? body.input : [];
    const found = locate(input);
    const side = kind === 'main' ? undefined : `@${kind}`;
    const plan = side ?? found.name;
    const index = side ? 0 : found.step ?? 0;
    const listed = plan !== undefined ? plans[plan]?.[index] : undefined;
    const context = { body, kind, plan, step: index, text: found.text, requests };
    let step = typeof listed === 'function' ? listed(context) : listed;
    const remote = input.some(entry => entry?.type === 'compaction_trigger');
    if (!step) step = kind === 'title' ? { text: JSON.stringify({ title: 'Fake title' }) }
      : kind === 'compact' ? (remote ? { compaction: 'Fake compaction summary.' } : { text: 'Fake compaction summary.' })
      : plan !== undefined ? { text: `[${plan} done]` } : { text: `REPLY to: ${(found.text ?? '').slice(0, 80)}` };
    return { step: { usage, ...step }, kind, plan, index, remote };
  }

  const server = createServer(async (req, res) => {
    // An absolute URI: Codex using the server as its plain-HTTP proxy to reach another host.
    if (/^[a-z]+:\/\//i.test(req.url)) { external.push(record({ proxy: 'http', target: req.url.replace(/[?#].*$/, '') })); res.writeHead(403); res.end(); return; }
    const parts = [];
    for await (const part of req) parts.push(part);
    const path = req.url.replace(/[?#].*$/, '');
    const host = req.socket instanceof TLSSocket ? req.headers.host : undefined; // a host ended here (the 'chatgpt' sign-in)
    const auth = String(req.headers.authorization ?? '').split(' ')[0] || undefined; // the scheme only, never the token
    try {
      if (req.method === 'POST' && RESPONSES_PATH.test(path)) {
        const body = JSON.parse(decodeBody(Buffer.concat(parts), req.headers['content-encoding']) || '{}');
        const { step, kind, plan, index, remote } = choose(body);
        const id = `resp_${++sequence}`;
        const entry = { path, host, kind, plan, step: index, model: body.model, effort: body.reasoning?.effort, auth, remote,
          encoding: req.headers['content-encoding'], tools: toolNames(body), items: (body.input ?? []).length };
        requests.push({ ...record(entry), body, headers: { ...req.headers, authorization: auth } });
        const headers = quotaHeaders(Object.hasOwn(step, 'quota') ? step.quota : quota);
        await answer(res, step, { id, callPrefix: `cx_${plan ?? 'echo'}_${index}`, chunkMs, headers, gates: name => gate(name).promise });
        return;
      }
      if (req.method === 'GET' && MODEL_PATH.test(path)) {
        others.push(record({ path, host, auth }));
        if (modelsDelayMs) await new Promise(resolve => setTimeout(resolve, modelsDelayMs));
        json(res, 200, { models }, { etag: '"fake-models-1"' }); return;
      }
      if (req.method === 'GET' && USAGE_PATH.test(path)) {
        others.push(record({ path, host, auth }));
        if (quota) json(res, 200, usagePayload(quota)); else json(res, 404, { detail: 'no quota' });
        return;
      }
      // Workspace routing (app-server/tests/common/auth_fixtures.rs:18): the account from the ChatGPT-Account-Id header,
      // no routing constraint. Codex does not start a ChatGPT session without it.
      if (req.method === 'GET' && /\/(?:wham|api\/codex)\/accounts\/check$/.test(path)) {
        others.push(record({ path, host, auth }));
        const id = String(req.headers['chatgpt-account-id'] ?? 'fake-account');
        if (revokedAccounts.has(id)) { json(res, 401, { detail: 'token revoked' }); return; }
        json(res, 200, { accounts: [{ id, workspace_backend_origin: 'https://chatgpt.com', account_routing_override: 'NO_CONSTRAINT',
          ...(Object.hasOwn(workspaces, id) && { name: workspaces[id] }) }] });
        return;
      }
      // No installed plugins (core-plugins/src/remote.rs:944).
      if (req.method === 'GET' && /\/ps\/plugins\/installed$/.test(path)) {
        others.push(record({ path, host, auth }));
        json(res, 200, { plugins: [], pagination: { next_page_token: null } });
        return;
      }
      if (await appsMcp(req, res, path, parts, entry => others.push(record({ host, auth, ...entry })))) return;
      if (req.method === 'POST' && /\/oauth\/(?:token|revoke)$/.test(path)) {
        others.push(record({ path, host }));
        // `rotate`: a refresh is answered with a new refresh token (the old one refused from then on), as ChatGPT does.
        const raw = Buffer.concat(parts).toString('utf8');
        let body = {};
        try { body = JSON.parse(raw); } catch { body = Object.fromEntries(new URLSearchParams(raw)); }
        if (rotate && /\/oauth\/token$/.test(path) && body.grant_type === 'refresh_token' && body.refresh_token && !revoked.has(body.refresh_token)) {
          revoked.add(body.refresh_token);
          const next = `${String(body.refresh_token).replace(/-r\d+$/, '')}-r${refreshes.length + 1}`;
          refreshes.push({ at: new Date().toISOString() });
          json(res, 200, { access_token: fakeJwt({ exp: Math.floor(Date.now() / 1000) + 365 * 86400 }), refresh_token: next });
          return;
        }
        json(res, 400, { error: 'invalid_grant', error_description: 'the fake never refreshes tokens' });
        return;
      }
      if (ABSENT_PATH.test(path)) { others.push(record({ method: req.method, path, host, auth, absent: true })); json(res, 404, { detail: 'not found' }); return; }
      unknown.push(record({ method: req.method, path, host, auth }));
      json(res, 404, { error: { message: `not faked: ${req.method} ${path}`, type: 'not_found' } });
    } catch (error) {
      unknown.push(record({ method: req.method, path, host, error: String(error?.message ?? error) }));
      if (!res.headersSent) json(res, 500, { error: { message: 'fake failed', type: 'server_error' } }); else res.destroy();
    }
  });
  // Responses over WebSocket (the built-in openai provider tries it first): 426 makes Codex use HTTP at once and for
  // the rest of the session (core/src/client.rs:1997; core/tests/common/responses.rs:1276).
  // A socket handed over by 'upgrade' or 'connect' is no longer the HTTP server's: a client that resets it (another
  // program behind the same proxy variables, agent-tabs-e2e's Antigravity CLI) must not take this process down.
  server.on('upgrade', (req, socket) => {
    socket.on('error', () => {});
    others.push(record({ path: req.url.replace(/[?#].*$/, ''), host: req.headers.host, websocket: true }));
    socket.end('HTTP/1.1 426 Upgrade Required\r\nconnection: close\r\ncontent-length: 0\r\n\r\n');
  });
  // CONNECT: an HTTPS request to another host through the proxy. A host of `tls.hosts` (the 'chatgpt' sign-in) is ended
  // here with the sandbox's certificate and served like a direct request; any other is refused, nothing leaves.
  server.on('connect', (req, socket) => {
    socket.on('error', () => {});
    const [host, port = '443'] = String(req.url).split(':');
    if (!certs || port !== '443' || !certs.hosts.includes(host)) { external.push(record({ proxy: 'connect', target: req.url })); socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    others.push(record({ proxy: 'mitm', target: req.url }));
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n', () => server.emit('connection', new TLSSocket(socket, { isServer: true, key: certs.key, cert: certs.cert })));
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => {
    const { port: bound } = server.address();
    const fake = {
      port: bound, url: `http://127.0.0.1:${bound}`, models, plans, ca: certs?.ca, tls: certs,
      requests, unknown, external, others,
      /** Let a step waiting at `gate: name` go on. */
      release: name => gate(name).release(),
      /** Change what the backend reports from now on (null: nothing). */
      setQuota: value => { quota = value; },
      revoked, revokedAccounts, refreshes, workspaces,
      get quota() { return quota; },
      /** The first recorded /responses request (from `from` on) that passes `test`, waiting up to `timeout` ms. */
      async waitFor(test, { timeout = 20_000, from = 0 } = {}) {
        for (const end = Date.now() + timeout; ; await sleep(50)) {
          const found = requests.slice(from).find(test);
          if (found) return found;
          if (Date.now() > end) throw new Error(`the fake got no such request in ${timeout} ms (${requests.length} so far: ${requests.map(entry => `${entry.kind}:${entry.plan ?? '-'}#${entry.step}`).join(' ')})`);
        }
      },
      close: () => new Promise(done => {
        for (const socket of sockets) socket.destroy();
        server.close(() => { if (tls === true && certs) rmSync(certs.dir, { recursive: true, force: true }); done(); });
      }),
    };
    resolve(fake);
  }));
}

/** The ChatGPT apps MCP server (codex_apps, streamable HTTP JSON-RPC at /backend-api/ps/mcp) with nothing in it;
 * without it the footer warns "MCP client for codex_apps failed to start". No server-sent stream (GET 405, as the MCP
 * spec allows) and sessions end quietly (DELETE 204). Returns whether it answered. */
async function appsMcp(req, res, path, parts, note) {
  if (!/\/ps\/mcp$/.test(path)) return false;
  if (req.method === 'GET' || req.method === 'DELETE') { note({ path, mcp: req.method }); res.writeHead(req.method === 'GET' ? 405 : 204); res.end(); return true; }
  if (req.method !== 'POST') return false;
  const message = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}');
  note({ path, mcp: message.method });
  if (message.id === undefined) { res.writeHead(202); res.end(); return true; }
  const results = {
    initialize: { protocolVersion: message.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-apps', version: '0' } },
    'tools/list': { tools: [] }, 'resources/list': { resources: [] }, 'resources/templates/list': { resourceTemplates: [] }, 'prompts/list': { prompts: [] }, ping: {},
  };
  const result = results[message.method];
  res.writeHead(200, { 'content-type': 'application/json', ...(message.method === 'initialize' && { 'mcp-session-id': 'fake-mcp-session' }) });
  res.end(JSON.stringify(result ? { jsonrpc: '2.0', id: message.id, result } : { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'not faked' } }));
  return true;
}
