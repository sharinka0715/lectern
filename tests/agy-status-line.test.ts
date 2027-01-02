import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { isolateTmux } from './helpers/private-tmux';
import { quoteShell as q } from '../src/backend/transport';
import { agyNativeActivity, agyStatusLineLaunch, agyStatusObservation, decodeAgyStatus, readAgyStatusSample } from '../src/agy/status-line';

const payload = {
  cwd: '/home/user/project', session_id: '79b8729e-f219-4232-a8e5-a19147b248c5', conversation_id: '79b8729e-f219-4232-a8e5-a19147b248c5',
  conversation_title: 'Fake title', model: { id: 'Fake Model', display_name: 'Fake Model' }, version: '1.5.26',
  context_window: { total_input_tokens: 13057, total_output_tokens: 5, context_window_size: 1000000, used_percentage: 1.3, remaining_percentage: 98.7,
    current_usage: { input_tokens: 12000, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } },
  product: 'antigravity', agent_state: 'tool_use', tool_confirmation_pending: true, pending_input_count: 1, terminal_width: 120,
};
const nonce = '0123456789abcdef0123456789abcdef';
const frame = (data: object, pid = 4242) => `${nonce},${pid},${Buffer.from(JSON.stringify(data)).toString('base64')}`;

test('agy status line: the sample decodes to the conversation, model, context and state', () => {
  const status = decodeAgyStatus(frame(payload))!;
  assert.deepEqual([status.conversationId, status.pid, status.title, status.modelId, status.contextWindowSize, status.usedPercentage, status.inputTokens],
    ['79b8729e-f219-4232-a8e5-a19147b248c5', 4242, 'Fake title', 'Fake Model', 1000000, 1.3, 13057]);
  // The context count is agy's (used_percentage is it over the window); the last request's usage only without it.
  assert.equal(decodeAgyStatus(frame({ ...payload, context_window: { ...payload.context_window, total_input_tokens: 0 } }))!.inputTokens, 12000);
  assert.deepEqual([status.state, status.confirmationPending, status.pendingInputs], ['tool_use', true, 1]);
  assert.deepEqual(agyNativeActivity(status), { status: 'waiting', waitingFor: 'permission prompt' });
  assert.deepEqual(agyNativeActivity({ ...status, confirmationPending: false }), { status: 'busy' });
  assert.deepEqual(agyNativeActivity({ ...status, confirmationPending: false, state: 'idle' }), { status: 'idle' });
  assert.equal(agyStatusObservation(status)?.sessionId, '79b8729e-f219-4232-a8e5-a19147b248c5');
  // Before agy has a conversation, and for anything that is not a sample.
  assert.equal(decodeAgyStatus(frame({ ...payload, conversation_id: '' }))?.conversationId, '');
  assert.equal(agyStatusObservation(decodeAgyStatus(frame({ ...payload, conversation_id: '' }))!), undefined);
  assert.equal(decodeAgyStatus(`${nonce},4242,invalid`), undefined);
  assert.equal(decodeAgyStatus(frame({ ...payload, product: 'claude' })), undefined);
});

test('agy status line: the launch command keeps the latest sample in its own pane', { skip: process.platform === 'win32' && 'tmux does not run on Windows' }, async () => {
  const tmux = isolateTmux('agystatus');
  try {
    const version = execFileSync('tmux', ['-V']).toString().trim();
    const launch = agyStatusLineLaunch(nonce, version);
    const command = JSON.parse(launch.settings).statusLine.command as string;
    const feed = (data: object) => `printf '%s' ${q(JSON.stringify(data))} | sh -c ${q(command)}`;
    const script = `${launch.register}; ${feed({ ...payload, agent_state: 'working' })}; ${feed({ ...payload, agent_state: 'idle' })}; exec sleep 30`;
    execFileSync('tmux', ['-L', 'agystatus', 'new-session', '-d', '-s', 'lectern-agy-test', 'sh', '-c', script]);
    const pane = execFileSync('tmux', ['-L', 'agystatus', 'list-panes', '-a', '-F', '#{pane_id}']).toString().trim();
    let status;
    for (let i = 0; i < 50 && status?.state !== 'idle'; i++) {
      const out = execFileSync('sh', ['-c', readAgyStatusSample(pane, 'agystatus')]).toString();
      status = decodeAgyStatus(out.replace(/\0$/, ''));
      if (status?.state !== 'idle') await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(status?.state, 'idle');
    assert.equal(status?.nonce, nonce);
    const panePid = execFileSync('tmux', ['-L', 'agystatus', 'display-message', '-p', '-t', pane, '#{pane_pid}']).toString().trim();
    assert.equal(String(status?.pid), panePid);

    // Oversized payload (> 24 KiB, as agy 1.6.1 emits when subagent prompts populate `subagents[].role`) must be
    // slimmed instead of overwritten with `invalid`, preserving UTF-8 title/cwd, model, effort, mode, context and quota.
    const big = {
      ...payload,
      conversation_title: '测试多子代理状态栏',
      cwd: '/tmp/中文路径',
      model: { id: 'Gemini Neon (XHigh)', display_name: 'Gemini Neon (XHigh)', effort: 'xhigh' },
      cycle_mode: 'auto',
      agent_state: 'working',
      subagents: Array.from({ length: 7 }, (_, i) => ({
        name: `agent-${i}`,
        role: `Prompt ${i}: ${'很长的子代理提示词内容 '.repeat(260)}`,
        model: 'Gemini Neon',
        status: 'running',
      })),
    };
    const bigJson = JSON.stringify(big);
    assert.ok(Buffer.byteLength(bigJson, 'utf8') > 40_000, 'fixture must exceed old 24 KiB cap');
    execFileSync('sh', ['-c', `TMUX_PANE=${q(pane)} sh -c ${q(command.replace(/\btmux\b/g, 'tmux -L agystatus'))}`], { input: bigJson });
    const rawStored = execFileSync('tmux', ['-L', 'agystatus', 'show-options', '-pqv', '-t', pane, `@lectern_agy_status_${nonce}`]).toString().trim();
    assert.notEqual(rawStored, 'invalid');
    assert.ok(rawStored.length < 4096, `expected slimmed payload < 4 KiB base64, got ${rawStored.length}`);
    const bigOut = execFileSync('sh', ['-c', readAgyStatusSample(pane, 'agystatus')]).toString();
    const decoded = decodeAgyStatus(bigOut.replace(/\0$/, ''))!;
    assert.equal(decoded.title, '测试多子代理状态栏');
    assert.equal(decoded.cwd, '/tmp/中文路径');
    assert.equal(decoded.modelName, 'Gemini Neon (XHigh)');
    assert.equal(decoded.effort, 'xhigh');
    assert.equal(decoded.mode, 'auto');
    assert.equal(decoded.state, 'working');
    assert.equal(decoded.inputTokens, 13057);

    // Without jq/python3/node in PATH, a 48 KiB payload still survives via the raised 192 KiB raw fallback limit.
    const minimalBin = execFileSync('mktemp', ['-d']).toString().trim();
    try {
      for (const tool of ['sh', 'head', 'base64', 'tr', 'tmux']) {
        const resolved = execFileSync('sh', ['-c', `command -v ${tool}`]).toString().trim();
        execFileSync('ln', ['-sf', resolved, `${minimalBin}/${tool}`]);
      }
      execFileSync('sh', ['-c', `PATH=${q(minimalBin)} TMUX_PANE=${q(pane)} sh -c ${q(command.replace(/\btmux\b/g, 'tmux -L agystatus'))}`], { input: bigJson });
      const fallbackOut = execFileSync('sh', ['-c', readAgyStatusSample(pane, 'agystatus')]).toString();
      const fallbackDecoded = decodeAgyStatus(fallbackOut.replace(/\0$/, ''))!;
      assert.equal(fallbackDecoded.modelName, 'Gemini Neon (XHigh)');
      assert.equal(fallbackDecoded.effort, 'xhigh');
      assert.equal(fallbackDecoded.mode, 'auto');
    } finally {
      execFileSync('rm', ['-rf', minimalBin]);
    }
  } finally { tmux.cleanup(); }
});

test('agy status line: a signed-in account adds effort, its permission mode and the quota of the model\'s group', async () => {
  const { readFileSync } = await import('node:fs');
  const { agyExecutionMode } = await import('../src/agy/status-line');
  const sample = JSON.parse(readFileSync(new URL('./fixtures/agy/subscription-status.json', import.meta.url), 'utf8'));
  const status = decodeAgyStatus(frame({ ...sample, conversation_id: payload.conversation_id }))!;
  assert.equal(status.effort, 'high');
  assert.equal(status.plan, 'Google AI Pro');
  assert.equal(agyExecutionMode(status)?.mode, 'auto');
  const gemini = agyStatusObservation(status)!;
  assert.equal(gemini.effort, 'high');
  // The shares keep their precision: the status bar rounds them, the hover card shows them (session-telemetry-display).
  const near = (actual: number | undefined, expected: number) => assert.ok(actual !== undefined && Math.abs(actual - expected) < 1e-9, `${actual} ≈ ${expected}`);
  near(gemini.fiveHour?.usedPercentage, 0.10105);
  near(gemini.sevenDay?.usedPercentage, 9.5915);
  assert.equal(gemini.sevenDay?.resetsAt, Date.parse('2026-12-14T01:12:15Z') / 1000);
  // Claude and GPT models count against the other group; an unused 5h window has no reset time.
  const claude = agyStatusObservation({ ...status, modelName: 'Claude Opus 5.5 (High)' })!;
  near(claude.sevenDay?.usedPercentage, 1.3986);
  assert.equal(claude.fiveHour?.resetsAt, undefined);
  assert.equal(agyStatusObservation(decodeAgyStatus(frame(payload))!)?.fiveHour, undefined);
  assert.equal(agyStatusObservation(decodeAgyStatus(frame(payload))!)?.agyQuota, undefined);
});

test('agy status line: each quota group counts on its own; the model picks the shown one and both go to the hover card', async () => {
  const { readFileSync } = await import('node:fs');
  const sample = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/agy/${name}`, import.meta.url), 'utf8'));
  const status = decodeAgyStatus(frame({ ...sample('subscription-status.json'), conversation_id: payload.conversation_id }))!;
  const observe = (modelName: string) => agyStatusObservation({ ...status, modelName, modelId: modelName })!;
  // The names agy reports; Orchestrator is in the Gemini group, as `agy usage` lists it.
  for (const [model, group] of [['Claude Opus 5.5 (High)', '3p'], ['Claude Sonnet 5.5 (Low)', '3p'], ['GPT-OSS 120B (Medium)', '3p'],
    ['Gemini 4 Neon (XHigh)', 'gemini'], ['Gemini 4 Neon (High)', 'gemini'], ['Orchestrator', 'gemini'], ['Orchestrator (Neon)', 'gemini']] as const) {
    const line = observe(model);
    assert.equal(line.agyQuota?.current, group, model);
    // The shown windows are the group's, and switching the model switches them.
    assert.deepEqual([line.fiveHour, line.sevenDay], [line.agyQuota!.groups[group]!.fiveHour, line.agyQuota!.groups[group]!.sevenDay], model);
  }
  const { groups } = observe('Gemini 4 Neon (High)').agyQuota!;
  assert.deepEqual(Object.keys(groups).sort(), ['3p', 'gemini']);
  assert.equal(groups['3p']!.fiveHour!.usedPercentage, 0);
  assert.equal(groups['3p']!.fiveHour!.resetsAt, undefined, 'reset_time 1970-01-01: none');
  assert.equal(groups.gemini!.fiveHour!.resetsAt, Date.parse('2026-12-08T21:09:35Z') / 1000);
  assert.notDeepEqual(observe('Claude Opus 5.5 (High)').sevenDay, observe('Gemini 4 Neon (High)').sevenDay);
  // A real Orchestrator sample (its 3p 5h bucket has no reset time at all).
  const orchestrator = agyStatusObservation(decodeAgyStatus(frame(sample('subscription-status-orchestrator.json')))!)!;
  assert.equal(orchestrator.modelName, 'Orchestrator (Neon)');
  assert.equal(orchestrator.agyQuota?.current, 'gemini');
  assert.ok(Math.abs(orchestrator.fiveHour!.usedPercentage - 20.879805) < 1e-9);
  assert.deepEqual(orchestrator.agyQuota?.groups['3p']?.fiveHour, { usedPercentage: 0 });
});

test('agy status line: clamps out-of-range remaining_fraction (agy 1.6.7 >1) and recovers 0% exhausted buckets omitted by Go omitempty', () => {
  const base = {
    ...payload,
    version: '1.6.7',
    model: { id: 'gemini-4-neon-xhigh', display_name: 'Gemini Neon (XHigh)', effort: 'xhigh' },
  };
  // Live agy 1.6.7 sample: remaining_fraction slightly exceeds 1.0 when full/refilling; negative overshoot clamps to 0.
  const over = agyStatusObservation(decodeAgyStatus(frame({
    ...base,
    quota: {
      'gemini-5h': { remaining_fraction: 1.0083991, reset_time: '2027-01-02T01:14:39Z', reset_in_seconds: 3839 },
      'gemini-weekly': { remaining_fraction: 1.0026186, reset_time: '2027-01-03T16:34:04Z', reset_in_seconds: 145404 },
      '3p-5h': { remaining_fraction: -0.004, reset_time: '2027-01-02T02:00:00Z' },
      '3p-weekly': { remaining_fraction: 1 },
    },
  }))!)!;
  assert.deepEqual(over.fiveHour, { usedPercentage: 0, resetsAt: Date.parse('2027-01-02T01:14:39Z') / 1000 });
  assert.deepEqual(over.sevenDay, { usedPercentage: 0, resetsAt: Date.parse('2027-01-03T16:34:04Z') / 1000 });
  assert.deepEqual(over.agyQuota?.groups.gemini, { fiveHour: over.fiveHour, sevenDay: over.sevenDay });
  assert.deepEqual(over.agyQuota?.groups['3p']?.fiveHour, { usedPercentage: 100, resetsAt: Date.parse('2027-01-02T02:00:00Z') / 1000 });

  // Exhausted buckets: Go json:"remaining_fraction,omitempty" drops remaining_fraction when 0, leaving reset_time / reset_in_seconds.
  // Empty / epoch-0 / malformed buckets without valid reset info must still be ignored.
  const exhausted = agyStatusObservation(decodeAgyStatus(frame({
    ...base,
    quota: {
      'gemini-5h': { reset_time: '2027-01-02T01:14:39Z', reset_in_seconds: 3839 },
      'gemini-weekly': { reset_in_seconds: 145404 },
      '3p-5h': {},
      '3p-weekly': { reset_time: '1970-01-01T00:00:00Z', reset_in_seconds: 0 },
      'bad-str': { remaining_fraction: 'oops', reset_time: '2027-01-02T01:14:39Z' },
      'bad-null': null,
    },
  }))!)!;
  assert.deepEqual(exhausted.fiveHour, { usedPercentage: 100, resetsAt: Date.parse('2027-01-02T01:14:39Z') / 1000 });
  assert.deepEqual(exhausted.sevenDay, { usedPercentage: 100 });
  assert.equal(exhausted.agyQuota?.groups['3p'], undefined);
  assert.equal(Object.keys(exhausted.agyQuota?.groups ?? {}).join(','), 'gemini');
});

test('agy status line: dynamically derives compactThreshold on agy >= 1.5.30 and falls back to cached value at 0% / 100%', () => {
  const renamed = agyStatusObservation(decodeAgyStatus(frame({
    ...payload,
    version: '1.6.0',
    model: { id: 'Gemini Neon (XHigh)', display_name: 'Gemini Neon (XHigh)', effort: 'xhigh' },
    context_window: { total_input_tokens: 175923, context_window_size: 1048576, used_percentage: 34.3599609375 },
  }))!)!;
  assert.deepEqual(renamed.compactThreshold, { tokens: 512000, source: 'model' });

  // Novel future model not in the static fallback table: dynamically detected from used_percentage.
  const novel = agyStatusObservation(decodeAgyStatus(frame({
    ...payload,
    version: '1.6.0',
    model: { id: 'Gemini Future (High)', display_name: 'Gemini Future (High)', effort: 'high' },
    context_window: { total_input_tokens: 150000, context_window_size: 1048576, used_percentage: 150000 * 100 / 768000 },
  }))!)!;
  assert.deepEqual(novel.compactThreshold, { tokens: 768000, source: 'model' });

  // At 100% clamped or 0% brand-new chat, the cached dynamic threshold prevents falling back to 256,000.
  const clamped = agyStatusObservation(decodeAgyStatus(frame({
    ...payload,
    version: '1.6.0',
    model: { id: 'Gemini Future (High)', display_name: 'Gemini Future (High)', effort: 'high' },
    context_window: { total_input_tokens: 790000, context_window_size: 1048576, used_percentage: 100 },
  }))!, undefined, 768000)!;
  assert.deepEqual(clamped.compactThreshold, { tokens: 768000, source: 'model' });
});

test('agy status line: the permission mode reads as Claude Code\'s, in the user\'s language', async () => {
  const { agyExecutionMode } = await import('../src/agy/status-line');
  const { setLocale } = await import('../src/shared/i18n');
  const idle = { ...decodeAgyStatus(frame({ ...payload, agent_state: 'idle' }))!, mode: undefined };
  const bare = { composer: { bare: true } };
  const shown = (mode: string | undefined, bypass?: boolean, state = 'idle', screen: Parameters<typeof agyExecutionMode>[2] = bare) => {
    const observed = agyExecutionMode({ ...idle, mode, state }, bypass, screen);
    return observed && [observed.mode, observed.label];
  };
  // agy 1.5.27, signed in (shift+tab: auto → plan → default → accept-edits) or through a gateway (no auto).
  assert.deepEqual(shown('auto'), ['auto', '自动']);
  assert.deepEqual(shown('accept-edits'), ['acceptEdits', '自动接受编辑']);
  assert.deepEqual(shown('plan'), ['plan', '计划']);
  // The default mode has no cycle_mode ("agentMode": "" in its settings), its empty box no hint …
  assert.deepEqual(shown(undefined), ['default', '手动']);
  // … but agy 1.5.27 leaves it out of other modes' samples too (a Google AI Pro account: "idle" with no cycle_mode right
  // after signing in, then "idle"/"auto"; "Auto mode: …" in the box all along): the box's hint says which mode, and a
  // box with a draft, or none read, says nothing (the last mode seen stays).
  assert.deepEqual(shown(undefined, false, 'idle', { composer: { modeHint: 'auto' } }), ['auto', '自动']);
  assert.deepEqual(shown(undefined, false, 'working', { composer: { modeHint: 'accept-edits' } }), ['acceptEdits', '自动接受编辑']);
  assert.equal(shown(undefined, false, 'idle', { composer: {} }), undefined);
  assert.equal(shown(undefined, false, 'idle', {}), undefined);
  assert.equal(agyExecutionMode({ ...idle, mode: undefined, state: 'idle' }), undefined);
  // … nor has any mode while agy signs in; a mode it does report then counts.
  assert.equal(shown(undefined, false, 'authenticating'), undefined);
  assert.equal(shown(undefined, false, 'initializing'), undefined);
  assert.deepEqual(shown('accept-edits', false, 'authenticating'), ['acceptEdits', '自动接受编辑']);
  assert.equal(agyExecutionMode(undefined), undefined);
  // --dangerously-skip-permissions leaves cycle_mode as it was ("auto" at start): tools no longer ask, except in plan mode.
  assert.deepEqual(shown('auto', true), ['bypassPermissions', '完全放行']);
  assert.deepEqual(shown(undefined, true), ['bypassPermissions', '完全放行']);
  assert.deepEqual(shown('plan', true), ['plan', '计划']);
  // A mode Lectern doesn't know: agy's word, as is.
  assert.deepEqual(shown('turbo-mode'), ['other', 'turbo-mode']);
  setLocale('en');
  try {
    assert.deepEqual(shown('accept-edits'), ['acceptEdits', 'Accept edits']);
    assert.deepEqual(shown(undefined), ['default', 'Manual']);
  } finally { setLocale('zh-CN'); }
});
