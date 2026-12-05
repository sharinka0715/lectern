import { fixtureClaudeConfig } from './helpers/claude-config';
import { isolateTmux } from './helpers/private-tmux';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Backend, quoteShell, runCommand } from '../src/backend';
import { inlineSettingArgument, type SettingChoices } from '../src/backend/native-settings';
import { readSettingReceipt } from '../src/core/settings-screen';
import type { Workspace } from '../src/shared/types';

test('native aliases, configured custom model IDs and effort levels switch inline; a model whose ID the menu hides keeps the menu', () => {
  const cases: [string, string | undefined, string | undefined][] = [
    ['Default (recommended)', 'Use the default model (currently Opus 5.5) · $4/$20 per Mtok', 'default'],
    ['Opus', 'Opus 5.5 · Best for everyday, complex tasks', 'opus'],
    ['Sonnet', 'Sonnet 5.5 · Efficient for routine tasks', 'sonnet'],
    ['Haiku', 'Haiku 5.5 · Fastest for quick answers', 'haiku'],
    ['Fable', 'Fable 5.2 · Most capable', 'fable'],
    ['Opus (1M context)', 'Opus 5.5 with 1M context', 'opus[1m]'],
    ['GPT-6-Luna (proxy)', 'codex/gpt-6-luna', undefined],
    ['Custom X', 'Custom model (gateway/custom-x)', 'gateway/custom-x'],
    ['gateway/custom-x', 'Custom model (gateway/custom-x)', 'gateway/custom-x'],
    ['Odd', 'Custom model (has space)', undefined],
    ['Gemini 4 Carbon', undefined, undefined],
    ['Default', 'Something else', undefined],
    ['Opus 4.1', 'Legacy', undefined],
  ];
  for (const [label, description, expected] of cases) assert.equal(inlineSettingArgument('model', { label, description }), expected, label);
  for (const level of ['low', 'medium', 'high', 'xhigh', 'max']) assert.equal(inlineSettingArgument('effort', { label: level }), level);
  assert.equal(inlineSettingArgument('effort', { label: 'Quick' }), undefined);
});

test('with the SDK value, aliases and configured custom models switch inline; other IDs keep the session-only menu', () => {
  const cases: [string, string | undefined, string, string | undefined][] = [
    ['Opus 5.5', 'For complex work and everyday tasks', 'opus', 'opus'],
    ['Sonnet 5.5', 'Custom Sonnet model (gateway/claude-sonnet-5-5[1m])', 'sonnet', 'sonnet'],
    ['Opus (1M context)', 'Opus 5.5 with 1M context', 'opus[1m]', 'opus[1m]'],
    // 2.1.329's default row names the model directly; its receipt is not verifiable inline.
    ['Default (recommended)', 'Opus 5.5 · Best for everyday, complex tasks', 'default', undefined],
    ['Default (recommended)', 'Use the default model (currently Opus 5.5) · $4/$20 per Mtok', 'default', 'default'],
    // A gateway label "Fable" whose value is another model: never /model fable.
    ['Fable', 'Fable 5.1 · Most capable for your hardest and longest-running tasks', 'claude-fable-5-1[1m]', undefined],
    ['Opus 4.8', 'Best for everyday, complex tasks', 'claude-opus-4-8', undefined],
    ['GPT-6-Luna', 'Codex · user@example.com · via proxy', 'codex/gpt-6-luna', undefined],
    ['Custom X', 'Custom model (gateway/custom-x)', 'gateway/custom-x', 'gateway/custom-x'],
  ];
  for (const [label, description, value, expected] of cases) assert.equal(inlineSettingArgument('model', { label, description, value }), expected, `${label} ${value}`);
  assert.equal(inlineSettingArgument('effort', { label: 'xhigh', value: 'xhigh' }), 'xhigh');
  assert.equal(inlineSettingArgument('effort', { label: 'auto', value: 'auto' }), undefined);
});

/** One menu's rows from the machine's model list, as the main process binds them. */
async function listChoices(backend: Backend, workspace: Workspace, kind: 'model' | 'effort'): Promise<SettingChoices> {
  const catalog = await backend.probeModelCatalog(workspace);
  return kind === 'model'
    ? { kind, command: '/model', complete: true, options: catalog.models.map(row => ({ label: row.label, description: row.description, value: row.value })) }
    : { kind, command: '/effort', complete: true, options: catalog.models[0].efforts.map(level => ({ label: level, value: level })) };
}

test('the receipt of an inline command is read only under that exact typed line', () => {
  const frame = (typed: string, receipt: string) => `old line\n❯ ${typed}\n  ⎿  ${receipt}\n─────────────\n❯ \n─────────────\n  ⏵⏵ auto mode on (shift+tab to cycle)\n`;
  const receipt = 'Set model to Haiku 5.5 and saved as your default for new sessions';
  assert.equal(readSettingReceipt(frame('/model haiku', receipt), 'model', ['old line'], '/model haiku'), receipt);
  assert.equal(readSettingReceipt(frame('/model haiku', receipt), 'model', ['old line']), undefined, 'a bare /model transaction ignores it');
  assert.equal(readSettingReceipt(frame('/model sonnet', receipt), 'model', ['old line'], '/model haiku'), undefined);
});

async function withFixture(t: { skip(message: string): void }, aliases: boolean, body: (backend: Backend, workspace: Workspace, capture: (pane: string) => Promise<string>, privateServer: ReturnType<typeof isolateTmux>) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'lectern-inline-')));
  const workspace: Workspace = { id: 'inline-' + randomUUID().slice(0, 6), name: 'Inline', kind: 'local', cwd: root };
  fixtureClaudeConfig(join(root, 'config'));
  const socket = 'inline-' + randomUUID().slice(0, 8);
  const privateServer = isolateTmux(socket);
  const backend = new Backend({ tmuxSocket: socket, claudeCommand: process.execPath,
    claudeArgs: [resolve('scripts/mock-claude.mjs'), '--fixture-config', join(root, 'config'), ...(aliases ? ['--alias-models'] : [])] });
  try {
    try { await runCommand(workspace, 'command -v tmux'); } catch { t.skip('tmux unavailable'); return; }
    const capture = async (pane: string) => (await runCommand(workspace, ['tmux', ...privateServer.args('capture-pane', '-p', '-t', pane)].map(quoteShell).join(' '))).stdout.toString();
    await body(backend, workspace, capture, privateServer);
  } finally {
    await backend.dispose();
    privateServer.cleanup();
    await rm(root, { recursive: true, force: true });
  }
}

test('inline mode switches model and effort with one typed command each and never opens the menu', { skip: process.platform === 'win32', timeout: 30_000 }, async t => {
  await withFixture(t, true, async (backend, workspace, capture) => {
    const session = await backend.createSession(workspace), paneId = session.paneId!;
    for (let i = 0; i < 80 && !(await capture(paneId)).includes('shortcuts'); i++) await new Promise(r => setTimeout(r, 25));
    for (const [kind, label] of [['model', 'Haiku'], ['effort', 'high'], ['model', 'Custom X']] as const) {
      const ticket = backend.bindSettingChoices(workspace, session.id, paneId, await listChoices(backend, workspace, kind));
      const choice = ticket.options.find(option => option.label === label)!;
      const verified = await backend.setSessionSetting(workspace, session.id, ticket.token, choice.id, undefined, 'inline');
      assert.equal(verified.options.find(option => option.current)?.label, label);
      assert.match(verified.nativeFeedback ?? verified.detail ?? '', /saved as your default|^$/);
    }
    const screen = await capture(paneId);
    assert.match(screen, /❯ \/model haiku\n\s+⎿ Set model to Haiku 5\.5 and saved as your default/);
    assert.match(screen, /❯ \/effort high\n\s+⎿ Set effort level to high \(saved as your default/);
    assert.match(screen, /❯ \/model gateway\/custom-x\n\s+⎿ Set model to gateway\/custom-x and saved as your default/);
    assert.doesNotMatch(screen, /❯ \/(?:model|effort)\s*$/m, 'the business pane never showed a bare menu command');
  });
});

// The CI capture after the refused Enter, with the previous advisory restored
// in beforeRedraw from the idle capture. Only the composer and its footer matter.
const effortRedraw = JSON.parse(readFileSync(new URL('./fixtures/settings/effort-enter-redraw.json', import.meta.url), 'utf8')) as {
  idle: string; beforeRedraw: string; afterRedraw: string;
};

// 'busy redraw': the same redraw while background subagents keep Claude Code busy (its session record
// says busy, the empty prompt back on screen): Enter is pressed again all the same (a CI failure of
// background-settings, 2.1.330 and 2.1.337).
for (const scenario of ['redraw', 'busy redraw', 'edited draft', 'repeated redraw', 'lost receipt', 'refused paste'] as const) {
  test(`inline effort handles ${scenario} at guarded command entry`, { skip: process.platform === 'win32', timeout: 30_000 }, async t => {
    const presence = process.env.LECTERN_MOCK_PRESENCE;
    if (scenario === 'busy redraw') process.env.LECTERN_MOCK_PRESENCE = '1';
    t.after(() => { if (presence === undefined) delete process.env.LECTERN_MOCK_PRESENCE; else process.env.LECTERN_MOCK_PRESENCE = presence; });
    await withFixture(t, true, async (backend, workspace, capture, privateServer) => {
      if (scenario === 'busy redraw') await listAgents(workspace, 'ready agents:3');
      const pane = await backend.createSession(workspace), paneId = pane.paneId!;
      if (scenario === 'busy redraw') {
        const sessions = join(workspace.cwd, 'config', 'sessions');
        const status = async () => { for (const name of await readdir(sessions).catch(() => [])) { try { return JSON.parse(readFileSync(join(sessions, name), 'utf8')).status; } catch {} } };
        for (let i = 0; i < 80 && await status() !== 'busy'; i++) await pause(50);
        assert.equal(await status(), 'busy', 'busy with its subagents');
      }
      for (let i = 0; i < 80 && !(await capture(paneId)).includes('shortcuts'); i++) await pause(25);
      const ticket = backend.bindSettingChoices(workspace, pane.id, paneId, await listChoices(backend, workspace, 'effort'));
      const choice = ticket.options.find(option => option.label === 'high')!;
      const transport = backend['transport'], run = transport.run.bind(transport);
      const capturePane = backend['tmux']('capture-pane', '-p', '-J', '-e', '-t', paneId);
      const sendKey = (key: string) => backend['tmux']('send-keys', '-t', paneId, key);
      const paint = (frame: string) => `printf '%s' ${quoteShell(frame)}`;
      let frame: string | undefined = effortRedraw.idle;
      let pastes = 0, enters = 0, erases = 0;
      const lostReceipt = new Error('Connection lost after dispatch');
      transport.run = async (target, script, options) => {
        if (!options?.tag?.startsWith('settings.') || !script.includes(capturePane)) return run(target, script, options);
        const paste = script.includes("'paste-buffer'");
        const enter = script.includes(sendKey('Enter'));
        const erase = script.includes(sendKey('C-u'));
        if (paste) pastes++;
        if (enter) enters++;
        if (erase) erases++;
        if (frame === undefined) return run(target, script, options);
        if (paste) {
          if (scenario === 'refused paste' && pastes <= 2) {
            frame = `Resize notice ${pastes}\n` + effortRedraw.idle;
            return run(target, script.replaceAll(capturePane, () => paint(frame!)), options);
          }
          script = script.replace(capturePane, () => paint(frame!));
          frame = effortRedraw.beforeRedraw;
        } else if (enter) {
          if (scenario === 'edited draft') {
            await runCommand(target, ['tmux', ...privateServer.args('send-keys', '-t', paneId, '-l', ' local')].map(quoteShell).join(' '));
            frame = effortRedraw.afterRedraw.replace(' high', ' high local');
          } else if (scenario === 'repeated redraw') {
            frame = frame === effortRedraw.beforeRedraw ? effortRedraw.afterRedraw : effortRedraw.beforeRedraw;
          } else if ((scenario === 'redraw' || scenario === 'busy redraw') && enters === 1) {
            frame = effortRedraw.afterRedraw;
          } else {
            // Check the fixture frame at dispatch, then observe the real TUI receipt.
            const result = await run(target, script.replace(capturePane, () => paint(frame!)), options);
            frame = undefined;
            if (scenario === 'lost receipt') throw lostReceipt;
            return result;
          }
        } else if (erase) {
          const result = await run(target, script.replace(capturePane, () => paint(frame!)), options);
          frame = undefined;
          return result;
        }
        return run(target, script.replaceAll(capturePane, () => paint(frame!)), options);
      };
      const apply = () => backend.setSessionSetting(workspace, pane.id, ticket.token, choice.id, undefined, 'inline');
      if (scenario === 'edited draft') await assert.rejects(apply, /没有执行.*没能清除/);
      else if (scenario === 'repeated redraw') await assert.rejects(apply, /没有执行.*已从原生输入框清除/);
      else if (scenario === 'lost receipt') await assert.rejects(apply, error => error === lostReceipt);
      else {
        const verified = await apply();
        assert.equal(verified.options.find(option => option.current)?.label, 'high');
      }
      assert.equal(pastes, scenario === 'refused paste' ? 3 : 1);
      assert.equal(enters, scenario === 'redraw' || scenario === 'busy redraw' ? 2 : scenario === 'repeated redraw' ? 4 : 1);
      assert.equal(erases, scenario === 'repeated redraw' ? 1 : 0);
      const screen = await capture(paneId);
      if (scenario === 'edited draft') assert.match(screen, /❯ \/effort high local/);
      else if (scenario === 'repeated redraw') assert.doesNotMatch(screen, /\/effort high/);
      else assert.equal(screen.match(/Set effort level to high/g)?.length, 1);
    });
  });
}

test('inline mode falls back to the session-only menu for a choice without an inline name', { skip: process.platform === 'win32', timeout: 30_000 }, async t => {
  await withFixture(t, false, async (backend, workspace, capture) => {
    const session = await backend.createSession(workspace), paneId = session.paneId!;
    for (let i = 0; i < 80 && !(await capture(paneId)).includes('shortcuts'); i++) await new Promise(r => setTimeout(r, 25));
    const ticket = backend.bindSettingChoices(workspace, session.id, paneId, await listChoices(backend, workspace, 'model'));
    const choice = ticket.options.find(option => option.label === 'Fixture Beta')!;
    const verified = await backend.setSessionSetting(workspace, session.id, ticket.token, choice.id, undefined, 'inline');
    assert.equal(verified.options.find(option => option.current)?.label, 'Fixture Beta');
    assert.match(await capture(paneId), /Set model to Fixture Beta for this session only/);
  });
});

test('two OSC-8 links on screen no longer erase the rows between them (custom model receipt)', async () => {
  const { stripTerminalEscapes } = await import('../src/core/screen');
  const link = (url: string) => `\x1b]8;id=x;${url}\x1b\\${url}\x1b]8;;\x1b\\`;
  const screen = [`▎ ${link('https://code.claude.com/docs/en/permission-modes')}`, '❯ /model gateway/custom-x',
    '  ⎿  Set model to gateway/custom-x and saved as your default for new sessions',
    `     ${link('https://code.claude.com/docs/en/model-config')} to set the window.`, '─'.repeat(40), '❯ ', '─'.repeat(40), '  ⏵⏵ auto mode on (shift+tab to cycle)', ''].join('\n');
  const plain = stripTerminalEscapes(screen);
  assert.match(plain, /❯ \/model gateway\/custom-x\n  ⎿  Set model to gateway\/custom-x/);
  assert.match(plain, /     https:\/\/code\.claude\.com\/docs\/en\/model-config to set the window\./);
  assert.equal(readSettingReceipt(screen, 'model', [], '/model gateway/custom-x'),
    'Set model to gateway/custom-x and saved as your default for new sessions https://code.claude.com/docs/en/model-config to set the window.');
});

// Claude Code 2.1.329+ lists running subagents below the input box, their timers ticking
// (tests/fixtures/task-rows-2.1.330/), and adds "↓ to manage" to the idle footer. The mock
// lists five, or seven ("↓ 2 more"), ticking every 250 ms, or every 40 ms for the stop key.
const listAgents = (workspace: Workspace, state: string) => mkdir(join(workspace.cwd, 'config'), { recursive: true })
  .then(() => writeFile(join(workspace.cwd, 'config', 'screen-state'), state));
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));

for (const timer of ['goal', 'background task'] as const) {
  test(`inline mode waits for the delayed paste echo with a ticking ${timer} timer`, { skip: process.platform === 'win32', timeout: 30_000 }, async t => {
    const mockEnv = { LECTERN_MOCK_PASTE_ECHO_MS: '150', LECTERN_MOCK_GOAL_TICK_MS: '25', LECTERN_MOCK_GOAL_EVAL_MS: '100', LECTERN_MOCK_STREAM_MS: '60' };
    const saved = Object.keys(mockEnv).map(key => [key, process.env[key]] as const);
    Object.assign(process.env, mockEnv);
    t.after(() => { for (const [key, value] of saved)
      if (value === undefined) delete process.env[key]; else process.env[key] = value; });
    await withFixture(t, true, async (backend, workspace, capture) => {
      if (timer === 'background task') await listAgents(workspace, 'ready agents:5@25');
      const session = await backend.createSession(workspace), paneId = session.paneId!;
      const waitFor = async (pattern: RegExp) => {
        let screen = await capture(paneId);
        for (let i = 0; i < 120 && !pattern.test(screen); i++) { await pause(25); screen = await capture(paneId); }
        assert.match(screen, pattern);
      };
      if (timer === 'goal') {
        await waitFor(/shortcuts/u);
        await backend.sendMessage(workspace, session.id, '/goal Pause after two checks goal-pause');
        await waitFor(/Goal paused · goal checks kept finding[\s\S]*◎ \/goal active \(\d+s\)/u);
      } else {
        await waitFor(/第 5 个子代理 +\d+s/u);
      }
      const ticket = backend.bindSettingChoices(workspace, session.id, paneId, await listChoices(backend, workspace, 'model'));
      const choice = ticket.options.find(option => option.label === 'Haiku')!;
      const verified = await backend.setSessionSetting(workspace, session.id, ticket.token, choice.id, undefined, 'inline');
      assert.equal(verified.options.find(option => option.current)?.label, 'Haiku');
      assert.match(await capture(paneId), /❯ \/model haiku\n\s+⎿ Set model to Haiku 5\.5 and saved as your default/u);
    });
  });
}

test('with subagents listed and ticking below the input box, inline and menu switches type, verify and read their receipt', { skip: process.platform === 'win32', timeout: 60_000 }, async t => {
  await withFixture(t, true, async (backend, workspace, capture) => {
    await listAgents(workspace, 'ready agents:5');
    const session = await backend.createSession(workspace), paneId = session.paneId!;
    const rounds = [
      ['agents:5', /↓ to manage\n\n {2}● main\n(?:.*第 \d 个子代理.*\n){4}.*第 5 个子代理/u, [['effort', 'high', 'inline'], ['model', 'Haiku', 'inline'], ['effort', 'low', 'menu'], ['model', 'Sonnet', 'menu']]],
      ['agents:7', /● main\n(?:.*\n){5} {2}↓ 2 more/u, [['effort', 'medium', 'inline'], ['model', 'Custom X', 'inline'], ['effort', 'high', 'menu'], ['model', 'Haiku', 'menu']]],
    ] as const;
    for (const [agents, listed, switches] of rounds) {
      await listAgents(workspace, `ready ${agents}`);
      for (let i = 0; i < 120 && !listed.test(await capture(paneId)); i++) await pause(25);
      for (const [kind, label, mode] of switches) {
        const ticket = backend.bindSettingChoices(workspace, session.id, paneId, await listChoices(backend, workspace, kind));
        const choice = ticket.options.find(option => option.label === label)!;
        const verified = await backend.setSessionSetting(workspace, session.id, ticket.token, choice.id, undefined, mode);
        assert.equal(verified.options.find(option => option.current)?.label, label, `${agents} ${mode} ${kind}`);
      }
      // The mock clears and redraws its whole screen at every tick: a read may catch a redraw half
      // done (on the macOS runner the pty hands it over in small pieces), so look a few times.
      let screen = await capture(paneId);
      for (let i = 0; i < 40 && !listed.test(screen); i++) { await pause(25); screen = await capture(paneId); }
      assert.match(screen, listed, `${agents} still listed`);
    }
    const screen = await capture(paneId);
    assert.match(screen, /❯ \/model gateway\/custom-x\n\s+⎿ Set model to gateway\/custom-x and saved as your default/);
    assert.match(screen, /Set effort level to high \(this session only\)/);
    assert.match(screen, /Set model to Haiku for this session only/);
  });
});

test('with subagents listed and ticking below the input box, the stop key is not refused', { skip: process.platform === 'win32', timeout: 60_000 }, async t => {
  // A reply that lasts (about 6 s) but fits the pane: a frame taller than the pane scrolls at
  // every redraw, and a read on a slow runner could catch the input box half redrawn.
  const pace = process.env.LECTERN_MOCK_STREAM_MS;
  process.env.LECTERN_MOCK_STREAM_MS = '250';
  t.after(() => { if (pace === undefined) delete process.env.LECTERN_MOCK_STREAM_MS; else process.env.LECTERN_MOCK_STREAM_MS = pace; });
  await withFixture(t, true, async (backend, workspace, capture, privateServer) => {
    await listAgents(workspace, 'ready agents:7@40');
    const session = await backend.createSession(workspace), paneId = session.paneId!;
    for (let i = 0; i < 120 && !(await capture(paneId)).includes('↓ 2 more'); i++) await pause(25);
    const pid = Number((await runCommand(workspace, ['tmux', ...privateServer.args('display-message', '-p', '-t', paneId, '#{pane_pid}')].map(quoteShell).join(' '))).stdout.toString());
    await backend.sendMessage(workspace, session.id, 'a reply to stop while the subagent timers tick');
    for (let i = 0; i < 120 && !(await capture(paneId)).includes('esc to interrupt'); i++) await pause(25);
    // A read of a redraw half done (40 ms ticks, see above) is refused before any key is sent: once more then.
    const stop = () => backend.turnAction(workspace, session.id, paneId, pid, { kind: 'stop' });
    await stop().catch(async error => {
      if (!/原生画面已变化|native screen changed/.test(String(error?.message))) throw error;
      await pause(100);
      await stop();
    });
    for (let i = 0; i < 120 && (await capture(paneId)).includes('esc to interrupt'); i++) await pause(25);
    assert.doesNotMatch(await capture(paneId), /esc to interrupt/, 'the reply stopped');
  });
});
