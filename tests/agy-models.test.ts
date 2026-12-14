// agy's model list as Lectern's model and effort menus (agy models, agy -p /model), and the status line's model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { agyLaunchChoices, agyModelCatalog, agyModelChoices, agyModelFamily, agyModelName, agyOrchestratorSettings, agyVariant, parseAgyModelList } from '../src/agy/models';
import { switchEchoes, switchRefusal } from '../src/agy/backend';
import { agyStatusObservation, decodeAgyStatus, type AgyStatus } from '../src/agy/status-line';
import { SessionSettingsCache, currentModelIndex } from '../src/main/session-settings-cache';
import type { CatalogEntry } from '../src/main/model-catalogs';
import { EFFORT_LEVELS, type EffortLevel, type ModelCatalog } from '../src/shared/model-catalog';
import { setLocale } from '../src/shared/i18n';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/agy/models/${name}`, import.meta.url), 'utf8');

test('a signed-in account: one row per model, its variants as efforts (agy 1.5.26 sample)', () => {
  const rows = agyModelChoices(parseAgyModelList(fixture('subscription.tsv')));
  assert.deepEqual(rows.map(row => [row.value, row.label, row.efforts.join(',')]), [
    ['gemini-4-neon', 'Gemini 4 Neon', 'low,medium,high,xhigh'],
    ['gemini-4-carbon', 'Gemini 4 Carbon', 'low,medium,high'],
    ['gemini-4-hydrogen', 'Gemini 4 Hydrogen', 'low,medium,high,xhigh'],
    // "(Neon)" is no effort: the Orchestrator variants are one row, as in agy's /model panel, with no effort of its own
    // (its Planner and Executor each have one), switching to the first variant when nothing else says which.
    ['gemini-pro-orchestrator-neon', 'Orchestrator', ''],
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
  assert.deepEqual(rows.at(-1)?.orchestrator, {});
  assert.deepEqual(agyModelName('Gemini 4 Neon (XHigh)'), { base: 'Gemini 4 Neon', effort: 'xhigh' });
  assert.deepEqual(agyModelName('Orchestrator (Neon)'), { base: 'Orchestrator (Neon)' });
  assert.deepEqual(['Gemini 4 Neon (XHigh)', 'Orchestrator (Neon)', 'Orchestrator', 'Gemini 3 Flash', 'Orchestrator Pro'].map(agyModelFamily),
    ['Gemini 4 Neon', 'Orchestrator', 'Orchestrator', undefined, undefined]);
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

test('a signed-in launch names the chosen variant: agy 1.5.30 refuses --effort while it starts', () => {
  const subscription = parseAgyModelList(fixture('subscription.tsv')), adc = parseAgyModelList(fixture('adc-part.tsv'));
  assert.deepEqual(agyVariant(subscription, 'gemini-4-neon', 'xhigh'), { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)' });
  assert.deepEqual(agyVariant(subscription, 'claude-opus-5-5', 'low'), { id: 'claude-opus-5-5-low', label: 'Claude Opus 5.5 (Low)' });
  // A base id that is itself a variant (ADC: gemini-3.5-flash is "Gemini 3.5 Flash (High)").
  assert.deepEqual(agyVariant(adc, 'gemini-3.5-flash', 'high'), { id: 'gemini-3.5-flash', label: 'Gemini 3.5 Flash (High)' });
  assert.deepEqual(agyVariant(adc, 'gemini-3.5-flash', 'low'), { id: 'gemini-3.5-flash-low', label: 'Gemini 3.5 Flash (Low)' });
  // Without a level: a model whose name has none (the Orchestrator's); a name without its level agy would take for
  // its default model. No such level, another model's: none (the launch keeps its flags).
  assert.deepEqual(agyVariant(subscription, 'gemini-pro-orchestrator-neon'), { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' });
  assert.equal(agyVariant(subscription, 'gemini-4-neon'), undefined);
  assert.equal(agyVariant(subscription, 'gemini-4-carbon', 'xhigh'), undefined);
  assert.equal(agyVariant(subscription, 'gemini-4-neo', 'high'), undefined);
  assert.equal(agyVariant(subscription, 'gemini-pro-orchestrator-neon', 'high'), undefined);
  // A level chosen alone is the default model's (agy -p /model); a model alone runs at the level the draft shows as
  // its default (the saved one where it has it, else medium): either way the launch names one variant.
  const catalog = agyModelCatalog(fixture('subscription.tsv'), fixture('current-adc.json'), '1.5.30');
  assert.deepEqual(agyLaunchChoices(catalog, { effort: 'high' }), { model: 'gemini-4-carbon', effort: 'high' });
  assert.deepEqual(agyLaunchChoices(catalog, { model: 'gemini-4-neon', effort: 'low' }), { model: 'gemini-4-neon', effort: 'low' });
  assert.deepEqual(agyLaunchChoices(catalog, { model: 'gemini-4-neon' }), { model: 'gemini-4-neon', effort: 'medium' });
  assert.deepEqual(agyLaunchChoices(catalog, { model: 'gemini-pro-orchestrator-neon' }), { model: 'gemini-pro-orchestrator-neon' });
  assert.deepEqual(agyLaunchChoices(catalog, {}), {});
  const xhigh = '{"command":{"name":"model","data":{"id":"gemini-4-neon-xhigh","label":"Gemini 4 Neon (XHigh)","effort":"xhigh"}}}';
  const saved = agyModelCatalog(fixture('subscription.tsv'), xhigh, '1.5.30');
  assert.deepEqual([agyLaunchChoices(saved, { model: 'gemini-4-hydrogen' }), agyLaunchChoices(saved, { model: 'gemini-4-carbon' })],
    [{ model: 'gemini-4-hydrogen', effort: 'xhigh' }, { model: 'gemini-4-carbon', effort: 'medium' }]);
  // Through a gateway: as before, the model and level as flags, defaults included.
  const gateway = agyModelCatalog(fixture('gateway.tsv'), fixture('current-gateway-carbon.json'), '1.5.30', true);
  assert.deepEqual(agyLaunchChoices(gateway, { effort: 'high' }), { model: 'gemini-4-carbon', effort: 'high' });
  assert.deepEqual(agyLaunchChoices(gateway, {}), { model: 'gemini-4-carbon', effort: 'medium' });
});

test('the status line reports the variant ("Gemini 4 Neon (High)", effort high): the menus mark its model and effort', () => {
  const status: AgyStatus = { nonce: '0'.repeat(32), pid: 7, conversationId: '39b23681-79ba-4167-aaf2-b44c56bc6cd2', confirmationPending: false, pendingInputs: 0,
    modelId: 'Gemini 4 Neon (High)', modelName: 'Gemini 4 Neon (High)', effort: 'high' };
  const line = agyStatusObservation(status)!;
  assert.equal(line.modelFamily, 'Gemini 4 Neon');
  assert.equal(line.effort, 'high');
  const catalog = agyModelCatalog(fixture('subscription.tsv'), fixture('current-adc.json'));
  assert.equal(catalog.models[currentModelIndex(catalog, undefined, line)!].label, 'Gemini 4 Neon');
  // An Orchestrator variant ("(Neon)" is no effort) marks the one Orchestrator row, whichever variant runs.
  for (const name of ['Orchestrator (Neon)', 'Orchestrator (Carbon)']) {
    const orchestrator = agyStatusObservation({ ...status, modelId: name, modelName: name, effort: undefined })!;
    assert.equal(orchestrator.modelFamily, 'Orchestrator');
    assert.equal(catalog.models[currentModelIndex(catalog, undefined, orchestrator)!].label, 'Orchestrator', name);
  }
  // A model without efforts matches by its whole name, and has no family.
  assert.equal(agyStatusObservation({ ...status, modelId: 'Gemini 3 Flash', modelName: 'Gemini 3 Flash', effort: undefined })!.modelFamily, undefined);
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

test('Orchestrator (agy 1.5.27 subscription samples): the saved Planner and Executor, the variant its row switches to', () => {
  const saved = agyOrchestratorSettings(fixture('settings-orchestrator.json'));
  assert.deepEqual(saved, { planner: 'Claude Opus 5.5 (High)', executor: 'Gemini 4 Neon (High)' });
  // A conversation's settings file wins for each role it names; unreadable files and other shapes say nothing.
  assert.deepEqual(agyOrchestratorSettings(fixture('settings-orchestrator.json'), '{"orchestrator":{"executor":"Gemini 4 Carbon (Low)"}}', 'not json', '{"orchestrator":"x"}', ''),
    { planner: 'Claude Opus 5.5 (High)', executor: 'Gemini 4 Carbon (Low)' });
  assert.deepEqual(agyOrchestratorSettings('{"orchestrator":{"planner":"bad\\u001b[31m","executor":7}}'), {});
  // New sessions start on that Orchestrator (agy -p /model): its row and variant are the default.
  const catalog = agyModelCatalog(fixture('subscription.tsv'), fixture('current-orchestrator.json'), '1.5.27', false, saved);
  assert.deepEqual(catalog.models.filter(row => row.orchestrator).map(row => [row.value, row.label, row.efforts, row.orchestrator]),
    [['gemini-pro-orchestrator-neon', 'Orchestrator', [], saved]]);
  assert.deepEqual(catalog.defaults, { settingModel: 'gemini-pro-orchestrator-neon', model: 'gemini-pro-orchestrator-neon' });
  // On another model by default: the first variant listed (any keeps the saved Planner and Executor).
  const carbon = agyModelCatalog(fixture('subscription.tsv'), fixture('current-adc.json'), '1.5.27', false, { executor: 'Gemini 4 Carbon (High)' });
  assert.equal(carbon.models.find(row => row.orchestrator)?.value, 'gemini-pro-orchestrator-neon');
  assert.equal(agyModelCatalog(fixture('subscription.tsv'), fixture('current-adc.json')).models.find(row => row.orchestrator)?.value, 'gemini-pro-orchestrator-neon');
  // Through an enterprise model gateway every row stays a plain model.
  assert.ok(!agyModelCatalog('gemini-pro-orchestrator\tOrchestrator\n', fixture('current-gateway.json'), undefined, true, saved).models.some(row => row.orchestrator));
});

function catalogEntry(catalog: ModelCatalog): CatalogEntry {
  return { catalog, generation: 0, rowIds: catalog.models.map((_, index) => `row-${index}`),
    effortIds: Object.fromEntries(EFFORT_LEVELS.map(level => [level, `effort-${level}`])) as Record<EffortLevel, string> };
}

test('Orchestrator running (status line sample): its row marked with the saved roles, no effort levels but why', () => {
  setLocale('zh-CN');
  const sample = Buffer.from(fixture('status-orchestrator.json')).toString('base64');
  const line = agyStatusObservation(decodeAgyStatus(`${'0'.repeat(32)},7,${sample}`)!)!;
  assert.deepEqual([line.modelId, line.modelName, line.modelFamily, line.effort], ['Orchestrator (Neon)', 'Orchestrator (Neon)', 'Orchestrator', undefined]);
  const saved = agyOrchestratorSettings(fixture('settings-orchestrator.json'));
  const cache = new SessionSettingsCache();
  const handle = cache.observe('target', line.sessionId, '%3', true, 7)!;
  const state = cache.state(handle, catalogEntry(agyModelCatalog(fixture('subscription.tsv'), fixture('current-orchestrator.json'), '1.5.27', false, saved)), line)!;
  assert.deepEqual(state.menus.model!.options.filter(option => option.current).map(option => [option.label, option.description]),
    [['Orchestrator', 'Planner：Claude Opus 5.5 (High)；Executor：Gemini 4 Neon (High)']]);
  assert.deepEqual(state.orchestrator, saved);
  assert.deepEqual(state.menus.effort!.options, []);
  assert.match(state.menus.effort!.detail!, /^Orchestrator 没有统一的推理强度.*这台机器保存的设置：Planner：Claude Opus 5\.5 \(High\)；Executor：Gemini 4 Neon \(High\)。$/);
  // Nothing saved: agy's defaults, said so; another model: no Orchestrator note.
  const unsaved = cache.state(handle, catalogEntry(agyModelCatalog(fixture('subscription.tsv'), fixture('current-orchestrator.json'))), line)!;
  assert.equal(unsaved.menus.model!.options.find(option => option.current)?.description, 'Planner 和 Executor 用默认设置');
  assert.match(unsaved.menus.effort!.detail!, /没有保存 Planner 和 Executor 的设置/);
  const neon = { ...line, modelId: 'Gemini 4 Neon (High)', modelName: 'Gemini 4 Neon (High)', modelFamily: 'Gemini 4 Neon', effort: 'high' };
  const other = cache.state(handle, catalogEntry(agyModelCatalog(fixture('subscription.tsv'), fixture('current-orchestrator.json'), '1.5.27', false, saved)), neon)!;
  assert.equal(other.orchestrator, undefined);
  assert.deepEqual(other.menus.effort!.options.map(option => [option.label, option.current]), [['low', false], ['medium', false], ['high', true], ['xhigh', false]]);
});
