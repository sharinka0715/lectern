// agy's model list as Lectern's model and effort menus (agy models, agy -p /model), and the status line's model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { agyModelCatalog, agyModelChoices, agyModelName, parseAgyModelList } from '../src/agy/models';
import { switchEchoes, switchRefusal } from '../src/agy/backend';
import { agyStatusObservation, type AgyStatus } from '../src/agy/status-line';
import { currentModelIndex } from '../src/main/session-settings-cache';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/agy/models/${name}`, import.meta.url), 'utf8');

test('a signed-in account: one row per model, its variants as efforts (agy 1.5.26 sample)', () => {
  const rows = agyModelChoices(parseAgyModelList(fixture('subscription.tsv')));
  assert.deepEqual(rows.map(row => [row.value, row.label, row.efforts.join(',')]), [
    ['gemini-4-neon', 'Gemini 4 Neon', 'low,medium,high,xhigh'],
    ['gemini-4-carbon', 'Gemini 4 Carbon', 'low,medium,high'],
    ['gemini-4-hydrogen', 'Gemini 4 Hydrogen', 'low,medium,high,xhigh'],
    // "(Neon)" is no effort: each Orchestrator stays its own row.
    ['gemini-pro-orchestrator-neon', 'Orchestrator (Neon)', ''],
    ['gemini-pro-orchestrator', 'Orchestrator (Carbon)', ''],
    ['gemini-pro-orchestrator-argon', 'Orchestrator (Argon)', ''],
    ['claude-opus-5-5', 'Claude Opus 5.5', 'low,medium,high'],
    ['claude-sonnet-5-5', 'Claude Sonnet 5.5', 'low,medium,high'],
  ]);
});

test('ids agy groups the same way: a variant that is the base id itself; a lone variant stays whole (ADC, 1.5.27)', () => {
  const rows = agyModelChoices(parseAgyModelList(fixture('adc-part.tsv')));
  assert.deepEqual(rows.map(row => [row.value, row.label, row.efforts.join(',')]), [
    ['gemini-3.5-flash', 'Gemini 3.5 Flash', 'low,medium,high'],
    ['gemini-3.1-pro-low-thinking', 'Gemini 3.1 Pro (Low)', ''],
    ['gemini-3.1-flash-lite-preview', 'Gemini 3.1 Flash Lite', ''],
    ['gemini-3-flash-preview', 'Gemini 3 Flash', ''],
    ['claude-opus-5-5', 'Claude Opus 5.5', 'low,medium,high,max'],
    ['gemini-pro-orchestrator', 'Orchestrator', ''],
  ]);
  assert.deepEqual(agyModelName('Gemini 4 Neon (XHigh)'), { base: 'Gemini 4 Neon', effort: 'xhigh' });
  assert.deepEqual(agyModelName('Orchestrator (Neon)'), { base: 'Orchestrator (Neon)' });
});

test('the default a new chat starts with: agy -p /model, its row and effort', () => {
  const catalog = agyModelCatalog(fixture('subscription.tsv'), fixture('current-adc.json'), '1.5.27');
  assert.equal(catalog.version, '1.5.27');
  assert.deepEqual(catalog.defaults, { settingModel: 'gemini-4-carbon', model: 'gemini-4-carbon-medium', effort: 'medium' });
  // A gateway: plain models, the default without an effort; there is no separate "Default" row.
  const gateway = agyModelCatalog('gemini-fake\tFake Model\ngemini-other\tOther Model\n', fixture('current-gateway.json'));
  assert.deepEqual(gateway.models.map(row => row.value), ['gemini-fake', 'gemini-other']);
  assert.deepEqual(gateway.defaults, { settingModel: 'gemini-fake', model: 'gemini-fake' });
  // An unreadable answer leaves the defaults unknown, the list still usable.
  assert.deepEqual(agyModelCatalog(fixture('subscription.tsv'), 'Error: not signed in').defaults, {});
});

test('the status line reports the variant ("Gemini 4 Neon (High)", effort high): the menus mark its model and effort', () => {
  const status: AgyStatus = { nonce: '0'.repeat(32), pid: 7, conversationId: '39b23681-79ba-4167-aaf2-b44c56bc6cd2', confirmationPending: false, pendingInputs: 0,
    modelId: 'Gemini 4 Neon (High)', modelName: 'Gemini 4 Neon (High)', effort: 'high' };
  const line = agyStatusObservation(status)!;
  assert.equal(line.modelFamily, 'Gemini 4 Neon');
  assert.equal(line.effort, 'high');
  const catalog = agyModelCatalog(fixture('subscription.tsv'), fixture('current-adc.json'));
  assert.equal(catalog.models[currentModelIndex(catalog, undefined, line)!].label, 'Gemini 4 Neon');
  // A model without efforts matches by its whole name; an Orchestrator's "(Neon)" is part of its name.
  const orchestrator = agyStatusObservation({ ...status, modelId: 'Orchestrator (Neon)', modelName: 'Orchestrator (Neon)', effort: undefined })!;
  assert.equal(orchestrator.modelFamily, undefined);
  assert.equal(catalog.models[currentModelIndex(catalog, undefined, orchestrator)!].value, 'gemini-pro-orchestrator-neon');
});

test('a refused switch: agy\'s answer under the newest echo, not an older one', () => {
  const screen = ['> /effort', '  ⎿  Effort set to low', '> /effort', '  ⎿  gemini-4-carbon has no "xhigh" effort (available: low, medium, high)', '────', '>', '────'].join('\n');
  assert.equal(switchEchoes(screen, 'effort'), 2);
  assert.equal(switchRefusal(screen, 'effort', 1), 'gemini-4-carbon has no "xhigh" effort (available: low, medium, high)');
  // The refusal was already there before this switch: not its answer.
  assert.equal(switchRefusal(screen, 'effort', 2), undefined);
  assert.equal(switchRefusal('> /model\n  ⎿  Model set to Gemini 3 Flash\n', 'model', 0), undefined);
  assert.equal(switchRefusal('> /model\n  ⎿  Model already set to Gemini 3 Flash\n', 'model', 0), undefined);
});
