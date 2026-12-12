// Switching a running Codex CLI conversation's model or level with `/model … --reasoning=…` (src/codex/settings.ts),
// read back from real Codex 0.177.3 screens (sandbox, Lectern's status line, 120 and 60 columns).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addedRows, codexHistoryRows, codexModelCommand, codexSwitchCommand, codexSwitchOutcome, codexSwitchRows } from '../src/codex/settings';
import type { ModelCatalog } from '../src/shared/model-catalog';
import { codexWorld, skipWithoutCodex } from './helpers/codex-sandbox';
import { codexIdle } from '../scripts/codex-matrix/sandbox.mjs';

const screen = (name: string) => readFileSync(new URL(`./fixtures/codex/screens/${name}.ansi`, import.meta.url), 'utf8');
const catalog: ModelCatalog = { observedAt: '', defaults: {}, models: [
  { value: 'gpt-fake-astra', label: 'Fake Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'persistent', 'max', 'ultra'] },
  { value: 'gpt-fake-mini', label: 'Fake Mini', efforts: ['low', 'medium'] },
] };

test('the commands: a level for the session\'s model; a model keeping the level it takes', () => {
  assert.equal(codexModelCommand({ model: 'gpt-6.3-astra', effort: 'persistent' }), '/model gpt-6.3-astra --reasoning=persistent');
  assert.equal(codexModelCommand({ effort: 'xhigh', speed: 'fast' }), '/model --reasoning=xhigh --speed=fast');
  assert.equal(codexSwitchCommand('effort', 'max', { effort: 'low' }, catalog), '/model --reasoning=max');
  assert.equal(codexSwitchCommand('model', 'gpt-fake-astra', { effort: 'medium' }, catalog), '/model gpt-fake-astra --reasoning=medium');
  // gpt-fake-mini has no xhigh: Codex starts it at its own default.
  assert.equal(codexSwitchCommand('model', 'gpt-fake-mini', { effort: 'xhigh' }, catalog), '/model gpt-fake-mini');
  assert.throws(() => codexModelCommand({ model: '--reasoning=x' }), /model/u);
  assert.throws(() => codexModelCommand({ effort: 'turbo' }), /level/u);
  assert.throws(() => codexModelCommand({ speed: 'fast; rm' }), /speed/u);
});

test('each switch\'s own row: confirmed, refused with Codex\'s words, a repeat, a model without a level', () => {
  const steps: [string, string, Parameters<typeof codexSwitchOutcome>[2], ReturnType<typeof codexSwitchOutcome>][] = [
    ['switch-start', 'switch-persistent', { model: 'gpt-fake-astra', effort: 'persistent' }, { state: 'confirmed', model: 'gpt-fake-astra', effort: 'persistent', by: 'row' }],
    ['switch-persistent', 'switch-refused-effort', { model: 'gpt-fake-mini', effort: 'high' },
      { state: 'refused', message: "Reasoning level 'high' is unavailable for gpt-fake-mini. Available: low, medium.", reason: 'effort', retry: false }],
    ['switch-refused-effort', 'switch-effort-only', { effort: 'max' }, { state: 'confirmed', model: 'gpt-fake-astra', effort: 'max', by: 'row' }],
    // The same command again adds the same row once more: still this switch's answer.
    ['switch-effort-only', 'switch-repeat', { effort: 'max' }, { state: 'confirmed', model: 'gpt-fake-astra', effort: 'max', by: 'row' }],
    ['switch-repeat', 'switch-unknown-model', { model: 'nosuch-model' },
      { state: 'refused', message: "Model 'nosuch-model' is unavailable. Use /model to see available models.", reason: 'model', retry: false }],
    ['switch-unknown-model', 'switch-model-default', { model: 'gpt-fake-mini' }, { state: 'confirmed', model: 'gpt-fake-mini', effort: 'low', by: 'row' }],
  ];
  for (const [before, after, expected, outcome] of steps) assert.deepEqual(codexSwitchOutcome(screen(before), screen(after), expected), outcome, `${before} → ${after}`);
  // Nothing new yet.
  assert.deepEqual(codexSwitchOutcome(screen('switch-persistent'), screen('switch-persistent'), { effort: 'persistent' }), { state: 'pending' });
  // Entering Plan mode writes a row of its own ("… medium for Plan mode."): not the answer to a /model.
  const plan = codexSwitchOutcome(screen('switch-model-default'), screen('switch-plan-mode'), { effort: 'medium' });
  assert.equal(plan.state, 'other');
});

test('a refusal wrapped at 60 columns (the next row at the left edge) is one message', () => {
  assert.deepEqual(codexSwitchOutcome(screen('switch-start-60'), screen('switch-refused-effort-60'), { model: 'gpt-fake-mini', effort: 'high' }),
    { state: 'refused', message: "Reasoning level 'high' is unavailable for gpt-fake-mini. Available: low, medium.", reason: 'effort', retry: false });
});

test('no row on screen (scrolled away, not drawn yet): the status line showing the switch confirms it', () => {
  const before = readFileSync(new URL('./fixtures/codex/screens/switch-start.txt', import.meta.url), 'utf8');
  const after = before.replace('Fake Astra · xhigh', 'Fake Astra · persistent');
  assert.notEqual(after, before);
  assert.deepEqual(codexSwitchOutcome(before, after, { label: 'Fake Astra', effort: 'persistent' }), { state: 'confirmed', effort: 'persistent', by: 'status-line' });
  // Unchanged, or showing something else: not yet.
  assert.deepEqual(codexSwitchOutcome(before, before, { label: 'Fake Astra', effort: 'xhigh' }), { state: 'pending' });
  assert.deepEqual(codexSwitchOutcome(before, after, { label: 'Fake Astra', effort: 'max' }), { state: 'pending' });
});

test('rows: the switch rows among the history, and what a later screen adds', () => {
  const rows = codexSwitchRows(codexHistoryRows(screen('switch-model-default')));
  assert.deepEqual(rows.map(row => [row.kind, row.kind === 'changed' ? row.scope : row.reason]),
    [['changed', 'session'], ['refused', 'effort'], ['changed', 'session'], ['changed', 'session'], ['refused', 'model'], ['changed', 'session']]);
  assert.deepEqual(codexSwitchRows(['• Model changed to gpt-fake-mini medium for Plan mode.', '• Model changed to gpt-6.3-astra medium',
    '• Model changed to codex-auto-fast fast for this session only', '■ Session is still starting; try /model again in a moment.', '■ Conversation interrupted']), [
    { kind: 'changed', model: 'gpt-fake-mini', effort: 'medium', scope: 'mode', text: 'Model changed to gpt-fake-mini medium for Plan mode.' },
    { kind: 'changed', model: 'gpt-6.3-astra', effort: 'medium', scope: 'default', text: 'Model changed to gpt-6.3-astra medium' },
    { kind: 'changed', model: 'codex-auto-fast', speed: 'fast', scope: 'session', text: 'Model changed to codex-auto-fast fast for this session only' },
    { kind: 'refused', reason: 'starting', text: 'Session is still starting; try /model again in a moment.' },
  ]);
  // Not scrolled, scrolled, repeated, nothing in common.
  assert.deepEqual(addedRows(['a', 'b'], ['a', 'b', 'c']), ['c']);
  assert.deepEqual(addedRows(['a', 'b', 'c'], ['b', 'c', 'd']), ['d']);
  assert.deepEqual(addedRows(['a', 'b'], ['a', 'b', 'b']), ['b']);
  assert.deepEqual(addedRows(['a'], ['x', 'y']), ['x', 'y']);
  assert.deepEqual(addedRows(['a'], ['a']), []);
});

test('a real Codex CLI: switches typed in its box, confirmed and refused as read back', { skip: skipWithoutCodex, timeout: 120_000 }, async () => {
  const world = await codexWorld({ mode: 'provider', apply: false, effort: 'medium' });
  try {
    const { sandbox } = world;
    const pane = sandbox.start({ args: ['-c', `tui.status_line=${JSON.stringify(['model', 'reasoning', 'run-state', 'context-used', 'approval-mode', 'permissions', 'fast-mode', 'thread-id'])}`],
      width: 120, height: 40 });
    await sandbox.waitScreen(text => codexIdle(text) && /Ready/u.test(text), { target: pane, timeout: 60_000, what: 'Codex idle' });
    const run = async (command: string, expected: Parameters<typeof codexSwitchOutcome>[2]) => {
      const before = sandbox.screen(pane, { ansi: true });
      await sandbox.send(command, { target: pane });
      let outcome = codexSwitchOutcome(before, sandbox.screen(pane, { ansi: true }), expected);
      for (const deadline = Date.now() + 5_000; outcome.state === 'pending' && Date.now() < deadline;) {
        await new Promise(resolve => setTimeout(resolve, 100));
        outcome = codexSwitchOutcome(before, sandbox.screen(pane, { ansi: true }), expected);
      }
      return outcome;
    };
    assert.deepEqual(await run(codexSwitchCommand('effort', 'high', { effort: 'medium' }), { effort: 'high', label: 'Fake Model' }),
      { state: 'confirmed', model: 'gpt-fake', effort: 'high', by: 'row' });
    assert.deepEqual(await run(codexModelCommand({ model: 'gpt-fake-mini', effort: 'high' }), { model: 'gpt-fake-mini', effort: 'high' }),
      { state: 'refused', message: "Reasoning level 'high' is unavailable for gpt-fake-mini. Available: low, medium.", reason: 'effort', retry: false });
    // The same switch twice: each answered by its own row.
    for (let round = 0; round < 2; round++)
      assert.deepEqual(await run(codexSwitchCommand('model', 'gpt-fake-mini', { effort: 'medium' }, catalog), { model: 'gpt-fake-mini', effort: 'medium' }), { state: 'confirmed', model: 'gpt-fake-mini', effort: 'medium', by: 'row' }, `round ${round}`);
    assert.match(sandbox.screen(pane), /Fake Mini · medium/u);
    assert.deepEqual(world.fake.requests, [], 'no model request');
  } finally { assert.deepEqual(await world.cleanup(), []); }
});
