#!/usr/bin/env node
// A deterministic offline TUI fixture. It uses a real PTY and real append-only JSONL.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
const args = process.argv.slice(2);
const arg = name => args[args.indexOf(name) + 1];
const config = arg('--fixture-config');
const settingsArg = args.includes('--settings') ? arg('--settings') : undefined;
const settingsFixture = process.env.LECTERN_SETTINGS_FIXTURE === '1';
const settings = settingsFixture && settingsArg ? JSON.parse(settingsArg.startsWith('/') ? readFileSync(settingsArg, 'utf8') : settingsArg) : undefined;
// --alias-models: native alias labels, so `/model <alias>` and `/effort <level>` apply inline.
const aliasModels = args.includes('--alias-models');
// One model table for the native menu rows and the SDK probe, as in Claude Code.
const efforts = ['low', 'medium', 'high'];
const fixtureTable = aliasModels ? [
  { value: 'sonnet', label: 'Sonnet', description: 'Sonnet 5.5 · Offline fixture model' },
  { value: 'haiku', label: 'Haiku', description: 'Haiku 5.5 · Offline fixture model' },
  // A configured custom model without its own description shows its ID (ANTHROPIC_CUSTOM_MODEL_OPTION).
  { value: 'gateway/custom-x', label: 'Custom X', description: 'Custom model (gateway/custom-x)' },
] : [
  { value: 'fixture-alpha', label: 'Fixture Alpha', description: 'Offline fixture model' },
  { value: 'fixture-beta', label: 'Fixture Beta', description: 'Offline fixture model' },
];
if (args.includes('-p') || args.includes('--print')) {
  // `claude -p --input-format stream-json …`: Lectern reads the model and effort
  // lists from initialize and get_settings, sends no prompt and closes stdin.
  if (!config) throw new Error('The fixture requires an isolated config');
  const behavior = (() => { try { return JSON.parse(readFileSync(path.join(config, 'probe-behavior.json'), 'utf8')); } catch { return {}; } })();
  mkdirSync(config, { recursive: true });
  appendFileSync(path.join(config, 'probe-calls.jsonl'), JSON.stringify({ args, cwd: process.cwd(), claudeConfigDir: process.env.CLAUDE_CONFIG_DIR ?? null }) + '\n');
  if (behavior.fail) { process.stderr.write(behavior.fail + '\n'); process.exit(1); }
  const reply = (requestId, response) => process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } }) + '\n');
  const rows = Array.isArray(settings?.availableModels) ? fixtureTable.filter(row => settings.availableModels.includes(row.value)) : fixtureTable;
  const models = behavior.models ?? rows.map(row => ({ value: row.value, resolvedModel: row.value, displayName: row.label, description: row.description,
    supportsEffort: true, supportedEffortLevels: efforts }));
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
      let request; try { request = JSON.parse(line); } catch { continue; }
      if (request.type !== 'control_request') continue;
      const kind = request.request?.subtype;
      if (kind === 'initialize') reply(request.request_id, { models, account: { subscriptionType: 'Fixture', apiProvider: 'firstParty' }, claude_code_version: '0.0.0-fixture' });
      else if (kind === 'get_settings' && !behavior.noSettings) reply(request.request_id, { applied: { model: models[0]?.value, effort: 'medium', ultracodeAvailable: false }, effective: settings ?? {},
        ...(settings && typeof settings.model === 'number' && { errors: [{ file: settingsArg, path: 'model', message: 'Expected string, but received number' }] }) });
      else process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: request.request_id, error: `Unsupported control request: ${kind}` } }) + '\n');
    }
  });
  process.stdin.on('end', () => setTimeout(() => process.exit(0), behavior.delayMs ?? 0));
} else {
const id = args.includes('--resume') ? arg('--resume') : arg('--session-id');
if (!id || !config) throw new Error('The fixture requires an isolated config and session ID');
// Launch options are recorded so tests can see what Lectern started.
mkdirSync(config, { recursive: true });
appendFileSync(path.join(config, 'launches.jsonl'), JSON.stringify({ args, id, ...(settingsFixture && {
  fileMode: settingsArg?.startsWith('/') ? statSync(settingsArg).mode & 0o777 : undefined,
  dirMode: settingsArg?.startsWith('/') ? statSync(path.dirname(settingsArg)).mode & 0o777 : undefined,
  settings,
}) }) + '\n');
const cwd = process.cwd();
// Where it works now: a prompt with `mock-cd:<dir>` runs `cd <dir>` first. Like Claude Code, later
// records carry the new directory and @-mentions are read from it; the file stays in the launch's project.
let current = cwd;
const project = path.join(config, 'projects', cwd.replace(/[^a-zA-Z0-9-]/g, '-'));
mkdirSync(project, { recursive: true });
const file = path.join(project, `${id}.jsonl`);
const record = (type, content, extra = {}) => ({
  type, uuid: randomUUID(), sessionId: id, cwd: current, timestamp: new Date().toISOString(),
  message: { role: type, content, ...extra },
});
// The newest record with a UUID: the parent of rows written with explicit links (permission prompts below).
let lastUuid;
const append = object => { appendFileSync(file, JSON.stringify(object) + '\n'); if (object.uuid) lastUuid = object.uuid; };
function renameSession(customTitle) {
  const metadata = { type: 'custom-title', customTitle, sessionId: id };
  append(metadata);
  const directory = path.join(project, id);
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, 'custom-title.json'), JSON.stringify(metadata));
}
if (args.includes('--name')) renameSession(arg('--name'));
let history = [];
if (existsSync(file)) {
  history = readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(line => {
    try {
      const r = JSON.parse(line);
      if (r.uuid) lastUuid = r.uuid;
      if (!['user', 'assistant'].includes(r.type)) return [];
      const content = r.message.content;
      return [{ role: r.type, text: typeof content === 'string' ? content : content.filter(b => b.type === 'text').map(b => b.text).join('\n\n') }];
    } catch { return []; }
  });
}
let input = '', pasted = false, busy = false, preview = '', generation = 0;
const pasteEchoMs = Number(process.env.LECTERN_MOCK_PASTE_ECHO_MS ?? 0);
let echoedInput = '', echoTimer;
let nativeMenu, selectedModel = 0, selectedEffort = 1, focus = 0;
const fixtureModels = fixtureTable.map(row => row.label);
const customModel = { label: 'Custom X', id: 'gateway/custom-x' };
const inlineName = label => fixtureTable.find(row => row.label === label).value;
const fixtureEfforts = efforts;
const modelDescription = label => fixtureTable.find(row => row.label === label).description;
// `claude --model <value> --effort <level>`: the session starts with them, saved nowhere.
if (args.includes('--model')) {
  const index = fixtureTable.findIndex(row => row.value === arg('--model'));
  if (index < 0) { process.stderr.write(`Unknown model: ${arg('--model')}\n`); process.exit(1); }
  selectedModel = index;
}
if (args.includes('--effort')) {
  const index = fixtureEfforts.indexOf(arg('--effort'));
  if (index < 0) { process.stderr.write(`error: option '--effort <level>' argument '${arg('--effort')}' is invalid\n`); process.exit(1); }
  selectedEffort = index;
}
// `--dangerously-skip-permissions` (full access, src/backend/bypass-launch.ts): <config>/bypass.json scripts what
// Claude Code does then (tests/fixtures/bypass-2.1.337/): `refuse`, its refusal as root (one line, exit 1); `consent`,
// its first-use consent (Down then Enter accepts, noted in <config>/bypass-accepted so later starts skip it; Enter on
// "No, exit" or Esc ends it); `disabled`, the mode turned off by settings (manual mode, with its notice).
const bypassAsked = args.includes('--dangerously-skip-permissions');
const bypassBehavior = bypassAsked ? (() => { try { return JSON.parse(readFileSync(path.join(config, 'bypass.json'), 'utf8')); } catch { return {}; } })() : {};
if (bypassBehavior.refuse) {
  process.stdout.write('--dangerously-skip-permissions cannot be used with root/sudo privileges for security reasons\r\n');
  process.exit(1);
}
let bypassConsent = bypassBehavior.consent && !existsSync(path.join(config, 'bypass-accepted')) ? { accept: false } : undefined;
const bypassOn = bypassAsked && !bypassBehavior.disabled;
const BYPASS_CONSENT = ['', '─'.repeat(64), '  WARNING: Claude Code running in Bypass Permissions mode', '',
  '  In Bypass Permissions mode, Claude Code will not ask for your approval before running potentially dangerous', '  commands.',
  '  This mode should only be used in a sandboxed container/VM that has restricted internet access and can easily be', '  restored if damaged.', '',
  '  By proceeding, you accept all responsibility for actions taken while running in Bypass Permissions mode.', '',
  '  https://code.claude.com/docs/en/security', ''];
// "<state> agents" also lists background work below the footer, as Claude Code 2.1.329+ does.
// "<state> agents:N" lists N subagents as 2.1.330 does: "● main", at most five of them with
// timers that tick, "↓ N more", and "↓ to manage" in the idle footer. "agents:N@ms" ticks
// every `ms` (default 250; Claude Code itself every second).
let fixtureState = 'ready', fixtureAgents = false, tickMs = 250;
const agentsSince = Date.now();
// <config>/agent-rows.json, when there, lists the subagents' rows instead, as 2.1.332 draws them: its type,
// its progress label or description, and the time since `startedAt` ([{ type, text, startedAt }]; see
// src/core/agent-progress.ts). It is read with screen-state and the rows redraw every second.
const rowsFile = path.join(config, 'agent-rows.json');
let fixtureRows = '';
const clock = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.floor(s % 3600 / 60)}m` : s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`; };
const listedRows = () => {
  let rows = [];
  try { rows = JSON.parse(fixtureRows); } catch {}
  const width = Math.max(0, ...rows.map(row => row.type.length));
  return ['', '  ● main', ...rows.map(row => `  ◯ ${row.type.padEnd(width)}  ${row.text}`.padEnd(72) + ` ${clock(Date.now() - Date.parse(row.startedAt))} · ↓ 4.2k tokens`)];
};
const agentRows = () => {
  if (fixtureRows) return listedRows();
  if (fixtureAgents === true) return ['', '  ⏺ main', '  ◯ general-purpose  检查归档中的版本信息          3m 8s · ↓ 141.6k tokens'];
  const tick = Math.floor((Date.now() - agentsSince) / tickMs);
  return ['', '  ● main', ...Array.from({ length: Math.min(fixtureAgents, 5) }, (_, i) => `  ◯ general-purpose  第 ${i + 1} 个子代理`.padEnd(60) + `${tick + i}s`),
    ...(fixtureAgents > 5 ? [`  ↓ ${fixtureAgents - 5} more`] : [])];
};
const stateFile = path.join(config, 'screen-state');
// Claude Code's look, which tells its reply from the rows around it (src/core/reply-rows.ts): the
// reply's bullet in the theme's text colour and its further rows two columns in; a notice's bullet
// grey; a waiting call's dim, and blank but still dim in the blinking frame.
const replyRow = text => `\x1b[97m⏺\x1b[39m ${text.replace(/\n/g, '\n  ')}`;
const noted = text => text.replace(/^⏺ /u, '\x1b[37m⏺\x1b[39m ');
const callBullet = blink => `\x1b[2m${blink ? ' ' : '⏺'}\x1b[0m`;
const chunkBytes = Number(process.env.LECTERN_MOCK_CHUNK_BYTES), chunkMs = Number(process.env.LECTERN_MOCK_CHUNK_MS);
const chunkGoalRow = process.env.LECTERN_MOCK_CHUNK_GOAL_ROW === '1';
// Force a single cut at a byte offset. A list cycles through offsets, with zero
// using the normal chunking mode for that frame.
const goalFrameSplits = (process.env.LECTERN_MOCK_CHUNK_SPLIT_AT ?? '0').split(',').map(Number)
  .filter(offset => Number.isSafeInteger(offset) && offset >= 0);
let nextGoalFrameSplit = 0;
const chunkWait = Number.isSafeInteger(chunkBytes) && chunkBytes > 0 && Number.isFinite(chunkMs) && chunkMs > 0
  ? new Int32Array(new SharedArrayBuffer(4)) : undefined;
function writeFrame(frame, indicator = '', splitAt = 0) {
  if (!chunkWait) { process.stdout.write(frame); return; }
  // Simulate a PTY delivering one frame in pieces without interleaving two draws.
  const bytes = Buffer.from(frame);
  let end = chunkBytes;
  if (splitAt > 0) {
    end = Math.min(splitAt, bytes.length);
  } else if (chunkGoalRow) {
    // Keep a split inside the timer text. Pausing at every boundary can block stdin
    // for several ticks before the fixture gets to paint a pasted draft.
    const start = indicator ? bytes.lastIndexOf(indicator + '\x1b[K\r\n') : -1;
    const boundary = (Math.floor(start / chunkBytes) + 1) * chunkBytes;
    end = start >= 0 && boundary < start + Buffer.byteLength(indicator) ? boundary : bytes.length;
  }
  for (let start = 0; start < bytes.length;) {
    if (start > 0) Atomics.wait(chunkWait, 0, 0, chunkMs);
    process.stdout.write(bytes.subarray(start, end));
    start = end;
    end = chunkGoalRow || splitAt > 0 ? bytes.length : end + chunkBytes;
  }
}
const draw = () => {
  if (bypassConsent) {
    writeFrame('\x1b[2J\x1b[H' + [...BYPASS_CONSENT, `  ${bypassConsent.accept ? ' ' : '❯'} No, exit`, `  ${bypassConsent.accept ? '❯' : ' '} Yes, I accept`, '',
      '  Enter to confirm · Esc to cancel'].join('\r\n'));
    return;
  }
  const lines = ['╭─ Claude Code · offline fixture ─╮', '  Local simulation · no model requests', ''];
  // The last four messages, with the goal's own rows among them (notes).
  let from = history.length;
  for (let shown = 0; from > 0 && shown < 4;) if (history[--from].role !== 'note') shown++;
  for (const message of history.slice(from)) lines.push(message.role === 'note' ? noted(message.text) : message.role === 'user' ? `❯ ${message.text}` : replyRow(message.text), '');
  if (preview) lines.push(replyRow(preview), '');
  if (busy && !permission) lines.push(evaluating ? '✻ Thinking… (running Stop hook · 1s · esc to interrupt)' : '✻ Thinking… (esc to interrupt)', '');
  if (fixtureState === 'compacting') lines.push('✻ Compacting conversation… (20m 27s · ↓ 842 tokens)', '');
  else if (fixtureState === 'progress') lines.push('✻ Whirring… (8s · ↓ 15 tokens)', '');
  if (nativeMenu === 'model') {
    lines.push('Select model', 'Switch between Claude models.', '',
      ...fixtureModels.map((label, index) => `${index === focus ? '❯' : ' '} ${index + 1}. ${label}${index === selectedModel ? ' ✔' : ''}    ${modelDescription(label)}`),
      '', 'Enter to set as default · s to use this session only · Esc to cancel');
  } else if (nativeMenu === 'effort') {
    const labels = fixtureEfforts.map(label => label.padEnd(12)).join('');
    const pointer = focus * 12 + Math.floor((fixtureEfforts[focus].length - 1) / 2);
    const track = '─'.repeat(labels.length - 1);
    lines.push('Effort', 'Faster                Smarter', track.slice(0, pointer) + '▲' + track.slice(pointer + 1),
      labels, '←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel');
  } else if (permission) {
    const rule = '╌'.repeat(64), options = ['Yes', "Yes, and don't ask again for echo commands in this project", 'No'];
    lines.push(`${callBullet(permission.blink)} Write a marker file`, `  ⎿  $ ${command}`, '', '─'.repeat(64), ' Bash command', ' Write a marker file', rule, ` ${command}`, rule,
      ' Do you want to proceed?', ...options.map((label, i) => ` ${i === permission.focus ? '❯' : ' '} ${i + 1}. ${label}`), '', ' Esc to cancel · Tab to amend');
  } else if (fixtureState === 'waiting') {
    lines.push('Permission required', 'Do you want to allow this action?', '❯ 1. Yes', '  2. No', 'Enter to confirm · Esc to cancel');
  } else {
    if (fixtureState === 'error') lines.push('● API Error: Server error mid-response. The response above may be incomplete.');
    const draft = pasteEchoMs > 0 ? echoedInput : input;
    const hint = busy ? '' : fixtureState === 'error' ? 'Resend your message to try again' : fixtureState === 'suggestion' ? 'Show another fixture example' : '';
    const entry = draft ? draft.replace(/\n/g, '\n  ') : hint ? `\x1b[7m${hint[0]}\x1b[0;2m${hint.slice(1)}\x1b[0m` : '';
    if (draft === '/model' || draft === '/effort') {
      lines.push(`❯ ${draft}       Set the session ${draft.slice(1)}`);
    }
    // The goal indicator (or a busy clear's notice) right-aligned on the row on top of the input box.
    goalIndicatorShown = goalIndicator();
    if (goalIndicatorShown) lines.push(goalIndicatorShown.padStart(64));
    else if (bypassAsked && !bypassOn) lines.push('Bypass permissions mode was disabled by settings'.padStart(64));
    // A draft that starts with `!` is in bash mode: `!` in place of ❯ (Claude Code takes the `!` as the mode).
    const shellDraft = draft.startsWith('!');
    lines.push('────────────────────────────────────────────────────────────────', shellDraft ? `! ${draft.slice(1).replace(/\n/g, '\n  ')}` : `❯ ${entry}`,
      '────────────────────────────────────────────────────────────────',
      shellDraft && !busy ? '  ! for shell mode'
        : bypassOn ? `  ⏵⏵ bypass permissions on (shift+tab to cycle)${['progress', 'compacting'].includes(fixtureState) ? ' · esc to interrupt' : ''}`
        : ['progress', 'compacting'].includes(fixtureState) ? '  ⏸ manual mode on · esc to interrupt' : '  ⏸ manual mode on · ? for shortcuts'
        + (typeof fixtureAgents === 'number' && !draft ? ' · ↓ to manage' : ''));
    if (fixtureAgents) lines.push(...agentRows());
  }
  // Ticking task rows (agents:N) and the blinking call above a permission dialog redraw in place,
  // as a TUI updates them: rows that do not change stay on screen throughout, and the frame ends up
  // as the cleared one would (erased after each row and around a bare line feed). Clearing first
  // let a read on a slow macOS runner, where the pty hands a frame over in pieces, catch the redraw
  // half done and refuse a key over rows that never changed.
  if (typeof fixtureAgents === 'number' || permission || goal || goalCleared) writeFrame('\x1b[H' + lines.map(line => line.replace(/\n/g, '\x1b[K\n\x1b[1K') + '\x1b[K').join('\r\n') + '\x1b[J',
    goal && !goal.paused ? goalIndicatorShown : undefined, goal && goalFrameSplits.length
      ? goalFrameSplits[nextGoalFrameSplit++ % goalFrameSplits.length] : 0);
  else writeFrame('\x1b[2J\x1b[H' + lines.join('\r\n'));
};
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
// Claude Code's own session record (<config>/sessions/<pid>.json), where Lectern reads the native
// status: written from the first permission prompt on and kept current until the process exits.
let presence;
const presenceFile = path.join(config, 'sessions', `${process.pid}.json`);
// Out of a turn: idle, or busy while subagents are listed (Claude Code keeps busy after its reply
// while background subagents run, the empty prompt back on screen).
const settled = () => fixtureAgents ? 'busy' : 'idle';
function setPresence(status, waitingFor) {
  if (!presence) {
    const procStart = process.platform === 'linux' ? readFileSync('/proc/self/stat', 'utf8').replace(/^.*\) /s, '').split(' ')[19]
      : execFileSync('ps', ['-p', String(process.pid), '-o', 'lstart='], { env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }).toString().trim();
    const socket = process.env.TMUX?.replace(/,\d+,\d+$/, '');
    if (!socket || !path.isAbsolute(socket) || !existsSync(path.dirname(socket))) throw new Error('Mock Claude requires its tmux pane socket');
    const tmux = execFileSync('tmux', ['-S', socket, 'display-message', '-p', '-t', process.env.TMUX_PANE, '#{session_name}:#{window_id}.#{pane_id}']).toString().trim();
    presence = { pid: process.pid, sessionId: id, cwd, procStart, startedAt: Date.now(), kind: 'interactive', entrypoint: 'cli', tmux };
    mkdirSync(path.dirname(presenceFile), { recursive: true });
    process.on('exit', () => rmSync(presenceFile, { force: true }));
  }
  writeFileSync(presenceFile + '.tmp', JSON.stringify({ ...presence, status, ...(waitingFor && { waitingFor }) }));
  renameSync(presenceFile + '.tmp', presenceFile);
}
// A prompt with `permission-late[:ms]` asks to run a Bash command in Claude Code 2.1.328's dialog and
// writes the call to the transcript only after `ms` (default 4000) or once answered; `permission-first`
// writes it at once but ahead of the prompt and its attachments, as Claude Code 2.1.300 and 2.1.310 can
// for a new session's first response. Up/Down/Enter, 1–3 and Esc answer as in Claude Code.
// Claude Code blinks the waiting call's bullet above its dialog (⏺ and a blank, about every 0.6 s):
// LECTERN_MOCK_BLINK_MS sets the period (0: steady). A key guard must not depend on that row.
let permission;
const command = 'echo allowed > allowed.txt', blinkMs = Number(process.env.LECTERN_MOCK_BLINK_MS ?? 600);
const linked = (type, content, parentUuid, extra = {}) => ({ ...record(type, content, extra), parentUuid: parentUuid ?? null });
function askPermission(text, mode, ms) {
  busy = true;
  history.push({ role: 'user', text });
  const call = linked('assistant', [{ type: 'tool_use', id: 'toolu_mock_' + randomUUID().slice(0, 8), name: 'Bash', input: { command, description: 'Write a marker file' } }],
    undefined, { id: randomUUID(), stop_reason: 'tool_use', model: fixtureModels[selectedModel] });
  permission = { focus: 0, call, written: false, blink: false };
  if (blinkMs > 0) permission.blinker = setInterval(() => { if (permission) { permission.blink = !permission.blink; draw(); } }, blinkMs);
  const prompt = linked('user', [{ type: 'text', text }], lastUuid);
  const date = { type: 'attachment', uuid: randomUUID(), parentUuid: prompt.uuid, sessionId: id, cwd: current, attachment: { type: 'date', date: new Date().toISOString().slice(0, 10) } };
  if (mode === 'first') {
    permission.written = true;
    append({ ...call, parentUuid: date.uuid });
    append(prompt); append(date);
  } else {
    append(prompt); append(date);
    call.parentUuid = date.uuid;
    permission.timer = setTimeout(() => { if (permission && !permission.written) { permission.written = true; append(call); } }, ms);
  }
  setPresence('waiting', 'permission prompt');
}
function decide(choice) {
  const { call, written, timer, blinker } = permission;
  permission = undefined;
  clearTimeout(timer); clearInterval(blinker);
  if (!written) append(call);
  const toolId = call.message.content[0].id;
  if (choice === 1 || choice === 2) {
    writeFileSync(path.join(cwd, 'allowed.txt'), 'allowed\n');
    const output = linked('user', [{ type: 'tool_result', tool_use_id: toolId, content: '' }], lastUuid);
    append(output);
    const reply = `已允许并运行：${command}`;
    append(linked('assistant', [{ type: 'text', text: reply }], output.uuid, { id: randomUUID(), stop_reason: 'end_turn', model: fixtureModels[selectedModel] }));
    history.push({ role: 'assistant', text: reply });
  } else {
    append(linked('user', [{ type: 'tool_result', tool_use_id: toolId, is_error: true,
      content: "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed." }], lastUuid));
    append(linked('user', [{ type: 'text', text: '[Request interrupted by user for tool use]' }], lastUuid));
  }
  busy = false;
  setPresence(settled());
}
// Claude Code's native /goal (2.1.331's records and screen, research in CLAUDE.md "目标"): `/goal <condition>`
// sets it and starts a turn; `/goal clear` (and stop|off|reset|none|cancel) clears it, at once even while
// busy (then only the cleared record, and "Goal cleared: …" on the notice row for 3 s). The condition picks
// what happens: goal-hold (not met, then a reply held until released or Esc, see `held`), goal-impossible,
// goal-retry (the check fails, retrying), goal-pause (unmet twice, then paused), goal-pausetool (Claude
// pauses it: "◎ /goal paused"), goal-checkin (deferred for background work, then a check-in after
// LECTERN_MOCK_GOAL_CHECKIN_MS); otherwise not met once, then met. Each check shows "running Stop hook"
// for LECTERN_MOCK_GOAL_EVAL_MS (default 600). The indicator's timer ticks every LECTERN_MOCK_GOAL_TICK_MS
// (default 1000, as Claude Code), counted as seconds.
let goal, goalCleared, evaluating = false;
const goalTickMs = Number(process.env.LECTERN_MOCK_GOAL_TICK_MS) || 1000;
const goalEvalMs = Number(process.env.LECTERN_MOCK_GOAL_EVAL_MS ?? 600);
const goalClear = /^(?:clear|stop|off|reset|none|cancel)$/i;
const now = () => new Date().toISOString();
const goalStatus = fields => append({ type: 'attachment', uuid: randomUUID(), sessionId: id, cwd: current, timestamp: now(), attachment: { type: 'goal_status', ...fields } });
const systemRecord = (subtype, fields) => append({ type: 'system', subtype, uuid: randomUUID(), sessionId: id, cwd: current, timestamp: now(), isMeta: false, ...fields });
const metaUser = content => append({ ...record('user', content), isMeta: true });
const goalCommandText = args => `<command-name>/goal</command-name>\n            <command-message>goal</command-message>\n            <command-args>${args}</command-args>`;
function goalIndicator() {
  if (!goal) return goalCleared && Date.now() < goalCleared.until ? `Goal cleared: ${goalCleared.condition}` : undefined;
  if (goal.paused) return '◎ /goal paused';
  const ticks = Math.floor((Date.now() - goal.setAt) / goalTickMs);
  // An accelerated timer (tests) keeps counting seconds, so the row changes at every tick.
  return '◎ /goal active' + (ticks < 1 ? '' : ticks < 60 || goalTickMs < 1000 ? ` (${ticks}s)` : ` (${Math.floor(ticks / 60)}m)`);
}
let goalIndicatorShown;
setInterval(() => { if (goalIndicator() !== goalIndicatorShown) draw(); }, Math.min(50, Math.max(5, goalTickMs / 3)));
// A reply held for a test (goal-hold, or a prompt with `mock-hold`) goes on until the test writes
// <config>/mock-release (consumed here) or Esc stops it: never on a timer, so a slow machine cannot end
// it before the test has looked.
const releaseFile = path.join(config, 'mock-release');
async function held(token) {
  while (token === generation && !existsSync(releaseFile)) await pause(50);
  if (token !== generation) return false;
  rmSync(releaseFile, { force: true });
  return true;
}
/** Streams `text` as the reply's preview, then writes it: false once Esc or a new turn took over. */
async function speak(text, token) {
  const chars = [...text], pace = Number(process.env.LECTERN_MOCK_STREAM_MS) || 100;
  for (let i = 0; i < chars.length; i += 12) {
    if (token !== generation) return false;
    preview = chars.slice(0, i + 12).join(''); draw(); await pause(pace);
  }
  if (token !== generation) return false;
  append(record('assistant', [{ type: 'text', text }], { id: randomUUID(), stop_reason: 'end_turn', model: fixtureModels[selectedModel] }));
  history.push({ role: 'assistant', text }); preview = ''; draw();
  return true;
}

/** One check of the goal when Claude would stop: "running Stop hook", then its verdict's records. */
async function evaluate(verdict, token) {
  evaluating = true; draw(); await pause(goalEvalMs); evaluating = false;
  if (token !== generation || !goal) return false;
  const { condition } = goal, hook = { hookCount: 1, hookInfos: [{ command: condition, promptText: condition }], hookErrors: [], failedHookErrorIndexes: [],
    hookAdditionalContext: [], preventedContinuation: false, stopReason: '', hasOutput: true, level: 'suggestion', toolUseID: randomUUID() };
  const stats = { iterations: ++goal.checks, durationMs: Date.now() - goal.setAt, tokens: 48 * goal.checks };
  if (verdict === 'not-met') {
    const reason = 'step two is not reported done yet';
    append({ ...record('user', `Stop hook feedback:\n[${condition}]: ${reason}`), isMeta: true, rowSource: 'harness', hookText: true });
    goalStatus({ met: false, condition, reason }); systemRecord('stop_hook_summary', hook);
    history.push({ role: 'note', text: '◯ Goal not yet met… continuing' });
  } else if (verdict === 'met') {
    goalStatus({ met: true, condition, reason: 'the assistant reported both steps done', ...stats }); systemRecord('stop_hook_summary', hook);
    history.push({ role: 'note', text: `✔ Goal achieved (${Math.round(stats.durationMs / 1000)}s · ${stats.iterations} turns · ${stats.tokens} tokens)` });
    goal = undefined;
  } else if (verdict === 'failed') {
    goalStatus({ met: false, failed: true, condition, reason: 'the condition contradicts itself', ...stats }); systemRecord('stop_hook_summary', hook);
    history.push({ role: 'note', text: `✘ Goal couldn't be achieved (0s · ${stats.iterations} turn · ${stats.tokens} tokens)` });
    goal = undefined;
  } else {
    append({ type: 'attachment', uuid: randomUUID(), sessionId: id, cwd: current, timestamp: now(), attachment: { type: 'hook_non_blocking_error', hookName: 'Stop',
      hookEvent: 'Stop', stderr: 'JSON validation failed', stdout: 'I cannot answer in JSON.', exitCode: 1, command: condition, durationMs: 9 } });
    systemRecord('stop_hook_summary', { ...hook, hookErrors: ['JSON validation failed'], failedHookErrorIndexes: [0] });
    notice('Goal still active · the goal check could not complete · retrying in 1 min (1/3) · send a message to retry now');
  }
  draw();
  return true;
}
const notice = content => { systemRecord('informational', { content, level: 'notice' }); history.push({ role: 'note', text: `⏺ ${content}` }); };
const endTurn = () => { systemRecord('turn_duration', { durationMs: 1000, messageCount: history.length }); busy = false; preview = ''; if (presence) setPresence(settled()); draw(); };

/** `/goal …` entered, idle or busy (Claude Code runs it at once). */
function goalCommand(args) {
  if (!args) return; // the status panel: Lectern never types it
  if (goalClear.test(args)) {
    const condition = goal?.condition;
    if (!condition) {
      systemRecord('local_command', { content: goalCommandText(args), level: 'info' });
      systemRecord('local_command', { content: '<local-command-stdout>No goal set</local-command-stdout>', level: 'info', commandRun: { command: 'goal', args } });
      history.push({ role: 'user', text: `/goal ${args}` }, { role: 'note', text: '  ⎿  No goal set' });
      return;
    }
    goalStatus({ met: true, sentinel: true, condition });
    goal = undefined;
    if (busy) goalCleared = { condition, until: Date.now() + 3000 };
    else {
      systemRecord('local_command', { content: goalCommandText(args), level: 'info' });
      systemRecord('local_command', { content: `<local-command-stdout>Goal cleared: ${condition}</local-command-stdout>`, level: 'info', commandRun: { command: 'goal', args } });
      history.push({ role: 'user', text: `/goal ${args}` }, { role: 'note', text: `  ⎿  Goal cleared: ${condition}` });
    }
    return;
  }
  goalStatus({ met: false, sentinel: true, condition: args });
  append(record('user', goalCommandText(args)));
  append({ ...record('user', `<local-command-stdout>Goal set: ${args}</local-command-stdout>`), turnOrigin: 'human' });
  metaUser(`A session-scoped Stop hook is now active with condition: "${args}". Briefly acknowledge the goal, then immediately start (or continue) working toward it.`);
  goal = { condition: args, setAt: Date.now(), checks: 0 };
  goalCleared = undefined;
  history.push({ role: 'user', text: `/goal ${args}` }, { role: 'note', text: `  ⎿  Goal set: ${args}` });
  if (!busy) void goalTurn(args);
}
async function goalTurn(condition) {
  busy = true;
  if (presence) setPresence('busy');
  const token = ++generation, has = marker => condition.includes(marker);
  if (has('goal-checkin')) {
    if (!await speak('Started the background work; waiting for it to finish.', token)) return;
    endTurn();
    await pause(Number(process.env.LECTERN_MOCK_GOAL_CHECKIN_MS) || 1500);
    if (!goal || goal.condition !== condition) return;
    const content = `<task-notification>\n<summary>Goal check-in: background work still running</summary>\n</task-notification>\n<system-reminder>\nGoal check-in: «${condition}» is still active, and evaluation has been deferred for 1 min because background work is still running:\n- bmock0001 · shell · sleep 80\nCheck on their progress (e.g. read their output). If they are progressing, say so briefly and keep waiting.\n</system-reminder>`;
    append({ type: 'queue-operation', operation: 'enqueue', timestamp: now(), sessionId: id, content });
    append({ type: 'queue-operation', operation: 'dequeue', timestamp: now(), sessionId: id });
    append({ ...record('user', content), origin: { kind: 'task-notification' }, promptSource: 'system', queueOrigin: { kind: 'task-notification', source: 'goal-checkin' } });
    history.push({ role: 'note', text: '⏺ Goal check-in: background work still running' });
    busy = true;
    const again = ++generation;
    if (await speak('Background work is still running; waiting for it.', again)) endTurn();
    return;
  }
  if (!await speak('Acknowledged the goal; step one done.', token)) return;
  if (has('goal-pausetool')) { notice('Goal paused · send a message to continue, or run /goal clear'); goal.paused = true; endTurn(); return; }
  if (has('goal-retry')) { if (await evaluate('error', token)) endTurn(); return; }
  if (has('goal-impossible')) { if (await evaluate('failed', token)) endTurn(); return; }
  if (!await evaluate('not-met', token)) return;
  if (has('goal-hold')) {
    preview = 'Still working on step two.'; draw();
    if (await held(token) && await speak('Still working on step two.', token)) endTurn();
    return;
  }
  if (!await speak('Step two done: both steps are now complete.', token)) return;
  if (has('goal-pause')) {
    if (!await evaluate('not-met', token)) return;
    notice('Goal paused · goal checks kept finding it unmet this turn · send a message to continue');
  } else if (!await evaluate('met', token)) return;
  endTurn();
}

/** The reply to a prompt with `mock-markdown`: at 12 characters a frame its Markdown changes shape as
 * it streams (content-fade-e2e): `**` closes a frame after it opens, a paragraph "1" becomes a list, a
 * paragraph of pipes becomes a table, an emoji sequence grows across frames, a code block fills. */
const markdownReply = '先显示的文字，**这段加粗要到后面才闭合**，然后接着写完下去吧。\n\n1. 第一项：日本語のテキスト\n2. 第二项 emoji 🧭👨\u200d👩\u200d👧' +
  '\n\n| 列 A | 列 B |\n| --- | --- |\n| 甲 | 乙 |\n\n```bash\necho 你好\n```\n\n最后一句。';

// `!command`, Claude Code's bash mode (src/shared/shell-command.ts): it runs the command itself (here with
// sh in the current directory), writing nothing meanwhile ("⎿ Running…" above the box); once it ends, two user
// records: `<bash-input>`, then `<bash-stdout>…<bash-stderr>` (all it printed under stdout, or under stderr
// when it failed; "(Bash completed with no output)"). With `mock-hold` in it, it runs until the test writes mock-release or
// Esc stops it: then, as Claude Code, only a caveat record, and the command back in the box in bash mode.
// With `mock-bang-reply` in it the model answers it afterwards, as in the cc-matrix sandbox.
async function bash(command) {
  busy = true;
  if (presence) setPresence('busy');
  const token = ++generation, started = now(), shown = { role: 'note', text: `! ${command}\n  ⎿  Running…` };
  history.push(shown); draw();
  if (command.includes('mock-hold') && !await held(token)) {
    metaUser('<local-command-caveat>The command below was run directly in Claude Code, not sent to you as a request, and its output goes straight to the user. It\'s recorded here as context for later messages.</local-command-caveat>');
    history.splice(history.indexOf(shown), 1);
    input = echoedInput = '!' + command;
    draw();
    return;
  }
  const { code, stdout, stderr } = await new Promise(resolve => execFile('/bin/sh', ['-c', command], { cwd: current, timeout: 60_000, maxBuffer: 4 << 20 },
    (error, out, err) => resolve({ code: error ? error.code ?? 1 : 0, stdout: String(out), stderr: String(err) })));
  if (token !== generation) return;
  const output = code ? { stdout: '', stderr: stdout + stderr } : { stdout: (stdout + stderr).replace(/\n$/, '') || '(Bash completed with no output)', stderr: '' };
  append({ ...record('user', `<bash-input>${command}</bash-input>`), timestamp: started });
  append({ ...record('user', `<bash-stdout>${output.stdout}</bash-stdout><bash-stderr>${output.stderr}</bash-stderr>`), turnOrigin: 'human' });
  shown.text = `! ${command}\n  ⎿  ${(output.stdout || output.stderr).split('\n')[0]}`;
  if (command.includes('mock-bang-reply') && await speak('看到了这条命令的输出。', token)) { endTurn(); return; }
  busy = false;
  if (presence) setPresence(settled());
  draw();
}

async function answer(text) {
  busy = true;
  if (presence) setPresence('busy');
  const token = ++generation;
  history.push({ role: 'user', text });
  append(record('user', [{ type: 'text', text }]));
  // Like Claude Code, every @-mentioned file that exists becomes an attachment row after the prompt.
  for (const match of text.matchAll(/(^|\s)@(?:"([^"\n]+)"|([^\s"]+))/g)) {
    const filename = path.resolve(current, match[2] ?? match[3]);
    if (!statSync(filename, { throwIfNoEntry: false })?.isFile()) continue;
    append({ type: 'attachment', uuid: randomUUID(), sessionId: id, cwd: current, timestamp: new Date().toISOString(),
      attachment: { type: 'file', filename, displayPath: path.relative(current, filename) } });
  }
  const move = /(?:^|\s)mock-cd:(\S+)/.exec(text);
  if (move && statSync(path.resolve(current, move[1]), { throwIfNoEntry: false })?.isDirectory()) {
    // The call is written in the old directory, its result in the new one.
    const call = { type: 'tool_use', id: 'toolu_mock_' + randomUUID().slice(0, 8), name: 'Bash', input: { command: `cd ${move[1]}`, description: 'Change directory' } };
    append(record('assistant', [call], { id: randomUUID(), stop_reason: 'tool_use', model: fixtureModels[selectedModel] }));
    current = path.resolve(current, move[1]);
    append(record('user', [{ type: 'tool_result', tool_use_id: call.id, content: '' }]));
  }
  const response = text.includes('mock-markdown') ? markdownReply : /hello|你好/i.test(text)
    ? '你好！这是运行在真实 tmux 中的离线模拟会话。\n\n回复先从终端画面逐段出现，然后由 JSONL 正文在原气泡内完成对齐。中文与 emoji 🧭 都会完整保留。\n\n你可以关闭窗口再回来，继续这个会话。'
    : `已收到你的消息：${text}\n\n这段回复正通过 tmux 抓屏显示。模型请求、登录状态和会话文件都由目标机器上的 Claude Code 管理。\n\n**落盘后**，正文会在同一个气泡内补全，不会追加第二份回复。\n\n\`\`\`bash\ntmux capture-pane -p -J\n\`\`\``;
  const chars = [...response];
  preview = '';
  // 12 characters per 100 ms; a test that must see each paragraph start sets a slower pace.
  const pace = Number(process.env.LECTERN_MOCK_STREAM_MS) || 100;
  for (let i = 0; i < chars.length; i += 12) {
    if (token !== generation) return;
    preview = chars.slice(0, i + 12).join('');
    draw();
    await pause(pace);
    if (!i && text.includes('mock-hold') && !await held(token)) return;
  }
  busy = false;
  draw();
  // Intentionally leave visible completed text ahead of its authoritative transcript.
  await pause(1000);
  if (token !== generation) return;
  const json = JSON.stringify(record('assistant', [{ type: 'text', text: response }], { id: randomUUID(), stop_reason: 'end_turn',
    model: fixtureModels[selectedModel], usage: { input_tokens: 1200 + history.length * 120, cache_read_input_tokens: 2000, cache_creation_input_tokens: 160, output_tokens: chars.length } })) + '\n';
  const bytes = Buffer.from(json);
  const split = Math.floor(bytes.length * 0.61);
  appendFileSync(file, bytes.subarray(0, split));
  await pause(150);
  appendFileSync(file, bytes.subarray(split));
  history.push({ role: 'assistant', text: response });
  preview = '';
  draw();
  // A message continues a paused goal, and the goal is checked when Claude stops.
  if (goal) { goal.paused = false; await evaluate('not-met', token); }
  if (presence) setPresence(settled());
}
process.stdin.setRawMode?.(true);
process.stdin.setEncoding('utf8');
let droppedPastes = 0, rewrittenRecords = 0;
process.stdin.resume();
process.stdout.write('\x1b[?2004h');
process.stdin.on('data', chunk => {
  let priorInput = input;
  const clearDraft = () => { input = echoedInput = priorInput = ''; clearTimeout(echoTimer); };
  // tmux bracketed paste is delivered as a single write in this fixture.
  for (let i = 0; i < chunk.length;) {
    // LECTERN_MOCK_DROP_SLASH_PASTES=n: the first n pastes that start with "/" are lost, as Claude Code
    // 2.1.321 once lost the pasted first line of a /goal of several lines (the lines typed after it landed).
    if (chunk.startsWith('\x1b[200~/', i) && droppedPastes < Number(process.env.LECTERN_MOCK_DROP_SLASH_PASTES ?? 0)) {
      const end = chunk.indexOf('\x1b[201~', i);
      if (end >= 0) { droppedPastes++; i = end + 6; continue; }
    }
    // LECTERN_MOCK_RECORD_AFTER_SLASH_PASTE=n: after each of the first n pastes that start with "/", the
    // session record is written again and again for 600 ms, as Claude Code does several times when a reply
    // ends while a /goal is being typed: Lectern's next guarded key is refused unsent.
    if (chunk.startsWith('\x1b[200~/', i) && presence && rewrittenRecords < Number(process.env.LECTERN_MOCK_RECORD_AFTER_SLASH_PASTE ?? 0)) {
      rewrittenRecords++;
      const until = Date.now() + 600, rewrite = setInterval(() => {
        if (Date.now() >= until) { clearInterval(rewrite); return; }
        presence = { ...presence, rewrites: (presence.rewrites ?? 0) + 1 };
        setPresence(busy ? 'busy' : settled());
      }, 5);
    }
    if (chunk.startsWith('\x1b[200~', i)) { pasted = true; i += 6; continue; }
    if (chunk.startsWith('\x1b[201~', i)) { pasted = false; i += 6; continue; }
    if (bypassConsent && !pasted) {
      const arrow = ['\x1b[A', '\x1b[B', '\x1bOA', '\x1bOB'].find(key => chunk.startsWith(key, i));
      if (arrow) { bypassConsent.accept = arrow.endsWith('B'); i += arrow.length; draw(); continue; }
      const key = chunk[i++];
      if ((key === '\r' || key === '\n') && bypassConsent.accept) {
        writeFileSync(path.join(config, 'bypass-accepted'), '');
        bypassConsent = undefined;
        draw();
      } else if (key === '\r' || key === '\n' || key === '\x1b') process.exit(key === '\x1b' ? 0 : 1);
      continue;
    }
    if (permission && !pasted) {
      const arrow = ['\x1b[A', '\x1b[B'].find(key => chunk.startsWith(key, i));
      if (arrow) { permission.focus = Math.max(0, Math.min(2, permission.focus + (arrow.endsWith('A') ? -1 : 1))); i += arrow.length; continue; }
      const key = chunk[i++];
      if (key === '\r' || key === '\n') decide(permission.focus + 1);
      else if (/^[1-3]$/.test(key)) decide(Number(key));
      else if (key === '\x1b') decide('cancel');
      else if (key === '\x03') process.exit(0);
      continue;
    }
    if (nativeMenu && !pasted) {
      const sequence = ['\x1b[A', '\x1b[B', '\x1b[C', '\x1b[D'].find(key => chunk.startsWith(key, i));
      if (sequence) {
        const backwards = sequence.endsWith('A') || sequence.endsWith('D');
        focus = Math.max(0, Math.min((nativeMenu === 'model' ? fixtureModels : fixtureEfforts).length - 1, focus + (backwards ? -1 : 1)));
        i += sequence.length; continue;
      }
      const key = chunk[i++];
      if (key === '\x1b') nativeMenu = undefined;
      else if (key === 's') {
        if (nativeMenu === 'model') selectedModel = focus; else selectedEffort = focus;
        const receipt = nativeMenu === 'model' ? `Set model to ${fixtureModels[focus]} for this session only`
          : `Set effort level to ${fixtureEfforts[focus]} (this session only): Offline fixture effort`;
        history.push({ role: 'user', text: `/${nativeMenu}\n  ⎿ ${receipt}` });
        nativeMenu = undefined;
      }
      else if (key === '\x03') process.exit(0);
      continue;
    }
    const char = chunk[i++];
    // Ctrl+C clears a draft, as Claude Code does (a `!` draft stays in bash mode: "!" left); with none it exits.
    if (char === '\x03') { if (!input) process.exit(0); const shell = input.length > 1 && input.startsWith('!'); clearDraft(); if (shell) input = echoedInput = priorInput = '!'; continue; }
    // Esc in the empty bash-mode box leaves bash mode.
    if (char === '\x1b' && !busy && input === '!') { input = echoedInput = ''; draw(); continue; }
    if (char === '\x1b') { generation++; busy = false; preview = ''; if (presence) setPresence(settled()); draw(); continue; }
    if (char === '\r' && !pasted) {
      const text = input.trim(); clearDraft();
      const inline = aliasModels && /^\/(model|effort) (\S+)$/.exec(text);
      const goalArgs = /^\/goal(?:\s+([\s\S]*))?$/i.exec(text);
      if (goalArgs) goalCommand((goalArgs[1] ?? '').trim());
      else if (!busy && (text === '/model' || text === '/effort')) {
        nativeMenu = text.slice(1); focus = nativeMenu === 'model' ? selectedModel : selectedEffort;
      } else if (!busy && inline) {
        const list = inline[1] === 'model' ? fixtureModels : fixtureEfforts;
        const index = list.findIndex(label => (inline[1] === 'model' ? inlineName(label) : label.toLowerCase()) === inline[2]);
        let receipt = inline[1] === 'model' ? `Model '${inline[2]}' not found` : `Unknown option: ${inline[2]}`;
        if (index >= 0 && inline[1] === 'model') { selectedModel = index; receipt = `Set model to ${list[index] === customModel.label ? customModel.id : list[index] + ' 5.5'} and saved as your default for new sessions`; }
        if (index >= 0 && inline[1] === 'effort') { selectedEffort = index; receipt = `Set effort level to ${list[index]} (saved as your default for new sessions): Offline fixture effort`; }
        history.push({ role: 'user', text: `${text}\n  ⎿ ${receipt}` });
      } else if (!busy && text.startsWith('/rename ')) {
        const requested = text.slice('/rename '.length);
        const reserved = path.join(config, 'fixture-occupied-name');
        const collision = existsSync(reserved) && readFileSync(reserved, 'utf8') === requested;
        renameSession(collision ? requested + '-2' : requested);
      } else if (text && !busy && /\bpermission-(?:late(?::\d+)?|first)\b/.test(text)) {
        const [, mode, ms] = /\bpermission-(late|first)(?::(\d+))?/.exec(text);
        askPermission(text, mode, Number(ms ?? 4000));
      } else if (text.startsWith('!') && !busy) void bash(text.slice(1));
      else if (text && !busy) void answer(text);
    } else if (!pasted && char === '\x15') { const shell = input.startsWith('!'); clearDraft(); if (shell) input = echoedInput = '!'; } // Ctrl+U clears this fixture's single-line draft.
    else if (char === '\x7f') input = input.slice(0, -1);
    // Like Claude Code's paste handler, which saves a pasted tab as four spaces.
    else input += pasted && char === '\t' ? '    ' : char;
  }
  // Timer redraws still run while the input echo is pending.
  if (pasteEchoMs > 0 && input !== priorInput) {
    clearTimeout(echoTimer);
    if (input) echoTimer = setTimeout(() => { echoedInput = input; draw(); }, pasteEchoMs);
    else echoedInput = '';
  }
  if (args.includes('--delayed-setting-redraw') && /^\/(?:model|effort)$/.test(input)) setTimeout(draw, 320);
  else draw();
});
// Test-only external state changes exercise native permission/error observations
// without using the read-only terminal as an input path.
// Read once before the first frame too, so a session started in a prompt never
// shows a ready input box first.
const readFixtureState = () => {
  let next = 'ready';
  try { next = readFileSync(stateFile, 'utf8').trim(); } catch {}
  const [state, agents = ''] = next.split(/\s+/);
  if (state === 'suggestion' && agents !== id) return ['ready', false];
  const listed = /^agents:([1-9]\d?)(?:@([1-9]\d{1,3}))?$/.exec(agents);
  tickMs = listed?.[2] ? Number(listed[2]) : 250;
  return [['ready', 'waiting', 'error', 'suggestion', 'progress', 'compacting'].includes(state) ? state : 'ready', listed ? Number(listed[1]) : agents === 'agents'];
};
const readFixtureRows = () => { try { return readFileSync(rowsFile, 'utf8').trim(); } catch { return ''; } };
[fixtureState, fixtureAgents] = readFixtureState();
fixtureRows = readFixtureRows();
let drawnTick = 0, drawnSecond = 0;
setInterval(() => {
  const [next, agents] = readFixtureState(), rows = readFixtureRows();
  const tick = Math.floor((Date.now() - agentsSince) / tickMs), second = Math.floor(Date.now() / 1000);
  if (next !== fixtureState || agents !== fixtureAgents || rows !== fixtureRows) {
    const listed = !!agents !== !!fixtureAgents;
    [fixtureState, fixtureAgents, fixtureRows] = [next, agents, rows];
    if (listed && presence && !busy) setPresence(settled());
    draw();
  }
  else if (typeof fixtureAgents === 'number' && tick !== drawnTick) { drawnTick = tick; draw(); }
  else if (fixtureAgents && fixtureRows && second !== drawnSecond) { drawnSecond = second; draw(); }
}, 25);
draw();
// LECTERN_MOCK_PRESENCE=1: the session record from the start, idle, as real Claude Code (2.1.300+) keeps it.
if (process.env.LECTERN_MOCK_PRESENCE === '1') setPresence(settled());
}
