// Antigravity CLI through an enterprise model gateway (agy 1.5.27, fake gateway samples): efforts are given at launch
// only (`--model <id> --effort <level>`), agy reports none and names the model by its default variant; Lectern's
// menus show the level it started the conversation with and restart it for another.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { agyGatewayEffort, agyGatewayLaunch, agyModelCatalog } from '../src/agy/models';
import { agyGatewayObservation, agyStatusObservation, type AgyStatus } from '../src/agy/status-line';
import { SessionSettingsCache, currentModelIndex } from '../src/main/session-settings-cache';
import { EFFORT_LEVELS, type EffortLevel, type ModelCatalog } from '../src/shared/model-catalog';
import type { CatalogEntry } from '../src/main/model-catalogs';
import { setLocale } from '../src/shared/i18n';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/agy/models/${name}`, import.meta.url), 'utf8');
const gateway = () => agyModelCatalog(fixture('gateway.tsv'), fixture('current-gateway-carbon.json'), '1.5.27', true);

test('a gateway\'s models: one row each, low/medium/high at launch, the level agy names as each one\'s default', () => {
  const catalog = gateway();
  assert.equal(catalog.gateway, true);
  assert.deepEqual(catalog.models.map(row => [row.value, row.label, row.efforts.join(','), row.defaultEffort]), [
    ['gemini-4-carbon', 'Gemini 4 Carbon', 'low,medium,high', 'medium'],
    ['gemini-4-neon', 'Gemini 4 Neon', 'low,medium,high', 'high'],
    // A model agy doesn't know: its own thinking default (a budget), no level.
    ['gemini-fake', 'gemini-fake', 'low,medium,high', undefined],
  ]);
  assert.deepEqual(catalog.defaults, { settingModel: 'gemini-4-carbon', model: 'gemini-4-carbon', effort: 'medium' });
  // Without the gateway (the same rows read otherwise) nothing changes: lone variants, no efforts.
  const plain = agyModelCatalog(fixture('gateway.tsv'), fixture('current-gateway-carbon.json'));
  assert.equal(plain.gateway, undefined);
  assert.deepEqual(plain.models.map(row => [row.label, row.efforts.length]), [['Gemini 4 Carbon (Medium)', 0], ['Gemini 4 Neon (High)', 0], ['gemini-fake', 0]]);
});

test('a gateway launch names the model and level, defaults included; a resume drops what the list no longer offers', () => {
  const catalog = gateway();
  assert.deepEqual(agyGatewayLaunch(catalog, {}), { model: 'gemini-4-carbon', effort: 'medium' });
  assert.deepEqual(agyGatewayLaunch(catalog, { effort: 'high' }), { model: 'gemini-4-carbon', effort: 'high' });
  assert.deepEqual(agyGatewayLaunch(catalog, { model: 'gemini-4-neon' }), { model: 'gemini-4-neon', effort: 'high' });
  assert.deepEqual(agyGatewayLaunch(catalog, { model: 'gemini-fake' }), { model: 'gemini-fake' });
  assert.deepEqual(agyGatewayLaunch(catalog, { model: 'gemini-fake', effort: 'low' }), { model: 'gemini-fake', effort: 'low' });
  // Remembered: a model gone from the gateway gives no flags (agy's default model); a level it no longer takes, its default.
  assert.deepEqual(agyGatewayLaunch(catalog, { model: 'gemini-gone', effort: 'low' }, true), {});
  assert.deepEqual(agyGatewayLaunch(catalog, { model: 'gemini-4-neon', effort: 'xhigh' as EffortLevel }, true), { model: 'gemini-4-neon', effort: 'high' });
});

test('the level a gateway conversation runs at: the launch level on the launch model, another model\'s own default', () => {
  const { models } = gateway();
  const launch = { model: 'gemini-4-carbon', effort: 'low' as const };
  assert.equal(agyGatewayEffort(models, 0, launch), 'low');
  // agy 1.5.27: after /model gemini-4-neon it sends Neon's default HIGH, an unknown model its budget, and back on
  // Carbon the launch level again.
  assert.equal(agyGatewayEffort(models, 1, launch), 'high');
  assert.equal(agyGatewayEffort(models, 2, launch), undefined);
  // Started without a level: the model's default; the model not known yet: the launch level only when no model was named.
  assert.equal(agyGatewayEffort(models, 0, { model: 'gemini-4-carbon' }), 'medium');
  assert.equal(agyGatewayEffort(models, undefined, launch), undefined);
  assert.equal(agyGatewayEffort(models, undefined, { effort: 'high' }), 'high');
});

const status: AgyStatus = { nonce: '0'.repeat(32), pid: 7, conversationId: '39b23681-79ba-4167-aaf2-b44c56bc6cd2', confirmationPending: false, pendingInputs: 0,
  // agy 1.5.27 through a gateway: model.id and display_name are both the default variant's name, at any level.
  modelId: 'Gemini 4 Carbon (Medium)', modelName: 'Gemini 4 Carbon (Medium)' };

test('the status line through a gateway: the model without agy\'s "(Medium)", the launch alongside; the menus find the row', () => {
  const line = agyGatewayObservation(agyStatusObservation(status)!, { model: 'gemini-4-carbon', effort: 'high' });
  assert.equal(line.modelName, 'Gemini 4 Carbon');
  assert.equal(line.modelId, 'Gemini 4 Carbon');
  assert.equal(line.effort, undefined);
  assert.deepEqual(line.agyGateway, { model: 'gemini-4-carbon', effort: 'high' });
  assert.equal(currentModelIndex(gateway(), undefined, line), 0);
  const unknown = agyGatewayObservation(agyStatusObservation({ ...status, modelId: 'gemini-fake', modelName: 'gemini-fake' })!, {});
  assert.equal(unknown.modelName, 'gemini-fake');
  assert.deepEqual(unknown.agyGateway, {});
  assert.equal(currentModelIndex(gateway(), undefined, unknown), 2);
});

function entry(catalog: ModelCatalog): CatalogEntry {
  return { catalog, generation: 0, rowIds: catalog.models.map(() => randomUUID()),
    effortIds: Object.fromEntries(EFFORT_LEVELS.map(level => [level, `effort-${level}`])) as Record<EffortLevel, string> };
}

test('a running gateway conversation\'s effort menu: the launch level current, a restart to choose another, why', () => {
  setLocale('en');
  const cache = new SessionSettingsCache();
  const handle = cache.observe('target', status.conversationId!, '%3', true, 4242)!;
  const base = { ...agyStatusObservation(status)!, sessionId: status.conversationId! };
  const menus = (launch: { model?: string; effort?: EffortLevel }, line = base) => cache.state(handle, entry(gateway()), agyGatewayObservation(line, launch))!.menus;
  const high = menus({ model: 'gemini-4-carbon', effort: 'high' });
  assert.equal(high.model!.options.find(option => option.current)?.label, 'Gemini 4 Carbon');
  assert.deepEqual(high.effort!.options.map(option => [option.label, option.current]), [['low', false], ['medium', false], ['high', true]]);
  assert.equal(high.effort!.relaunch, true);
  assert.match(high.effort!.detail!, /can't change the reasoning effort mid-conversation/);
  // Switched to Neon (agy names it "(High)", its default): Neon's level, not the launch's.
  const neon = { ...agyStatusObservation({ ...status, modelId: 'Gemini 4 Neon (High)', modelName: 'Gemini 4 Neon (High)' })!, sessionId: status.conversationId! };
  assert.equal(menus({ model: 'gemini-4-carbon', effort: 'low' }, neon).effort!.options.find(option => option.current)?.label, 'high');
  // An unknown model on agy's own default: no level current, and the note says so.
  const fake = { ...agyStatusObservation({ ...status, modelId: 'gemini-fake', modelName: 'gemini-fake' })!, sessionId: status.conversationId! };
  const none = menus({ model: 'gemini-fake' }, fake).effort!;
  assert.equal(none.options.some(option => option.current), false);
  assert.match(none.detail!, /own default thinking setting/);
  // Signed in (no gateway): agy reports the effort, and the menu switches it in place.
  const signedIn = cache.state(handle, entry(agyModelCatalog(fixture('subscription.tsv'), fixture('current-adc.json'))),
    { ...base, modelId: 'Gemini 4 Neon (High)', modelName: 'Gemini 4 Neon (High)', modelFamily: 'Gemini 4 Neon', effort: 'high' })!.menus.effort!;
  assert.equal(signedIn.relaunch, undefined);
  assert.equal(signedIn.options.find(option => option.current)?.label, 'high');
});

test('a gateway conversation\'s launch is remembered apart from its settings file, for a resume after the app restarts', async t => {
  const { mkdtemp, rm, readFile, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { ConversationSettingsStore } = await import('../src/main/conversation-settings-store');
  const root = await mkdtemp(join(tmpdir(), 'lectern-agy-launch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = { kind: 'local' as const }, chat = randomUUID(), conversation = randomUUID();
  const store = new ConversationSettingsStore(root);
  await store.load();
  await store.saveAgyLaunch(target, chat, { model: 'gemini-4-carbon', effort: 'high' });
  // No settings file decided by that: the first resume still asks for one.
  assert.equal(store.get(target, chat), undefined);
  await store.save(target, chat, '~/agy.json');
  await store.saveAgyLaunch(target, chat, { model: 'gemini-4-neon' });
  assert.deepEqual([store.get(target, chat), store.agyLaunch(target, chat)], [{ settingsFile: '~/agy.json' }, { model: 'gemini-4-neon' }]);
  // The conversation agy named takes the chat's launch and settings file once, never over its own.
  await store.inherit(target, chat, conversation);
  await store.saveAgyLaunch(target, chat, { model: 'gemini-4-carbon', effort: 'low' });
  await store.inherit(target, chat, conversation);
  const restored = new ConversationSettingsStore(root);
  await restored.load();
  assert.deepEqual(restored.agyLaunch(target, conversation), { model: 'gemini-4-neon' });
  assert.deepEqual(restored.agyLaunch(target, chat), { model: 'gemini-4-carbon', effort: 'low' });
  assert.deepEqual(restored.get(target, chat), { settingsFile: '~/agy.json' });
  assert.deepEqual(restored.get(target, conversation), { settingsFile: '~/agy.json' });
  // Only a model value and a level are kept from the file.
  const file = join(root, 'conversation-settings.json'), text = JSON.parse(await readFile(file, 'utf8'));
  for (const launch of Object.values(text.agyLaunch) as Record<string, unknown>[]) Object.assign(launch, { model: '--evil', effort: 'turbo', extra: 1 });
  await writeFile(file, JSON.stringify(text));
  const odd = new ConversationSettingsStore(root);
  await odd.load();
  assert.deepEqual(odd.agyLaunch(target, chat), {});
});
