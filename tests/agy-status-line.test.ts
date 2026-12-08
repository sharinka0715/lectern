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
    ['79b8729e-f219-4232-a8e5-a19147b248c5', 4242, 'Fake title', 'Fake Model', 1000000, 1.3, 12000]);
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
  assert.ok(gemini.fiveHour!.usedPercentage >= 0 && gemini.fiveHour!.usedPercentage < 1);
  assert.equal(gemini.sevenDay?.usedPercentage, 9.6);
  assert.equal(gemini.sevenDay?.resetsAt, Date.parse('2026-12-14T01:12:15Z') / 1000);
  // Claude and GPT models count against the other group; an unused 5h window has no reset time.
  const claude = agyStatusObservation({ ...status, modelName: 'Claude Opus 5.5 (High)' })!;
  assert.equal(claude.sevenDay?.usedPercentage, 1.4);
  assert.equal(claude.fiveHour?.resetsAt, undefined);
  assert.equal(agyStatusObservation(decodeAgyStatus(frame(payload))!)?.fiveHour, undefined);
});
