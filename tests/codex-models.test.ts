// Codex CLI's model list, efforts and new-session defaults (src/codex/models.ts): the target's filters (awk), the
// configuration's layers, the sign-in, and the whole target command against a stub codex and a real one in a sandbox.
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CODEX_CONFIG_AWK, CODEX_CONFIG_KEYS, CODEX_MODEL_FIELDS, CODEX_MODELS_AWK, CodexCatalogs, codexConfig, codexConfigLines, codexModelCatalog,
  codexModelRow, codexModelsScript, codexRoute, parseCodexModelsOutput, tomlValue, type CodexModelsOutput } from '../src/codex/models';
import { EFFORT_LEVELS, defaultEffortFor, effortDescription, effortsFor, type EffortLevel } from '../src/shared/model-catalog';
import { SessionSettingsCache } from '../src/main/session-settings-cache';
import type { CatalogEntry } from '../src/main/model-catalogs';
import { setLocale } from '../src/shared/i18n';
import { codexWorld, skipWithoutCodex } from './helpers/codex-sandbox';

/** These run their command in /bin/sh with awk (the target's shell): Windows has neither as the target does. */
const posix = process.platform === 'win32' && 'POSIX sh and awk';

setLocale('en');
const fixturePath = (name: string) => fileURLToPath(new URL(`./fixtures/codex/models/${name}`, import.meta.url));
const awk = (program: string, input: string, vars: Record<string, string>, env: Record<string, string> = {}) => {
  const result = spawnSync('awk', [...Object.entries(vars).flatMap(([key, value]) => ['-v', `${key}=${value}`]), program], {
    input, encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', ...env } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
};
const modelLines = (input: string) => awk(CODEX_MODELS_AWK, input, { keep: CODEX_MODEL_FIELDS.join(',') }).split('\n').filter(Boolean);

test('the models filter keeps each row and only its model fields (the real cache\'s rows, pretty-printed)', { skip: posix }, () => {
  const lines = modelLines(readFileSync(fixturePath('models-cache.json'), 'utf8'));
  assert.equal(lines.length, 13);
  for (const line of lines) {
    const row = JSON.parse(line);
    assert.deepEqual(Object.keys(row).filter(key => !(CODEX_MODEL_FIELDS as readonly string[]).includes(key)), []);
  }
  // The instructions, the nested "models" of model_messages and the cache's identity never come out.
  assert.doesNotMatch(lines.join('\n'), /Placeholder|not-a-row|identity|etag/u);
  assert.deepEqual(JSON.parse(lines[0]).supported_reasoning_levels.map((level: { effort: string }) => level.effort),
    ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']);
});

test('the models filter reads the built-in catalog (one line of JSON), a bare array, and escapes inside strings', { skip: posix }, () => {
  const bundled = modelLines(readFileSync(fixturePath('bundled.json'), 'utf8'));
  assert.equal(bundled.length, 15);
  assert.deepEqual(bundled.map(line => JSON.parse(line).slug).slice(-3), ['gpt-daybreak-red-latest', 'gpt-5.5', 'codex-auto-review']);
  const bare = modelLines('[{"slug":"a","description":"say \\"hi\\" \\\\ {x} [y]","extra":{"slug":"b"}},\n {"slug":"c","priority":2}]');
  assert.deepEqual(bare.map(line => JSON.parse(line)), [{ slug: 'a', description: 'say "hi" \\ {x} [y]' }, { slug: 'c', priority: 2 }]);
  // Not a catalog: nothing.
  assert.deepEqual(modelLines('{"other":[{"slug":"x"}]}'), []);
});

test('a row as Lectern keeps it: levels and their words, visibility, the API filter, context fields', { skip: posix }, () => {
  const [astra] = modelLines(readFileSync(fixturePath('models-cache.json'), 'utf8'));
  const row = codexModelRow(astra)!;
  assert.equal(row.slug, 'gpt-6.3-astra');
  assert.equal(row.displayName, 'GPT-6.3-Astra');
  assert.equal(row.defaultEffort, 'low');
  assert.equal(row.efforts.find(level => level.effort === 'persistent')?.description, 'Keep working on long-running tasks');
  assert.deepEqual([row.hidden, row.contextWindow, row.maxContextWindow, row.percent, row.autoCompactLimit], [false, 272_000, 872_000, 95, undefined]);
  assert.equal(codexModelRow('{"slug":"--model"}'), undefined, 'a slug that would be an option');
  assert.equal(codexModelRow('not json'), undefined);
  assert.equal(codexModelRow('{"slug":"x","visibility":"hide","supported_in_api":false}')?.hidden, true);
  assert.equal(codexModelRow('{"slug":"x","supported_in_api":false}')?.inApi, false);
});

const rowsOf = (name: string) => modelLines(readFileSync(fixturePath(name), 'utf8')).map(line => codexModelRow(line)!);
const empty = { values: {}, trust: {} };
const output = (over: Partial<CodexModelsOutput> = {}): CodexModelsOutput => ({ home: '/home/user/.codex', version: '0.177.3', login: 'chatgpt',
  user: empty, profile: empty, root: '', layers: [], catalogs: [{ source: 'cache', path: '/home/user/.codex/models_cache.json', signature: '1-2', rows: rowsOf('models-cache.json') }], ...over });

test('a ChatGPT sign-in: the picker\'s models by priority, each with its own levels, defaults and words (real cache rows)', { skip: posix }, () => {
  const catalog = codexModelCatalog(output({ user: codexConfigLines('k\tmodel\t"gpt-6.3-astra"\nk\tmodel_reasoning_effort\t"xhigh"\nk\tservice_tier\t"default"') }));
  // Hidden rows (gpt-reserve, gpt-5.6-sol, gpt-5.6-terra, codex-auto-review) are not listed, as in /model (screens-real/model.txt).
  assert.deepEqual(catalog.models.map(row => row.label), ['GPT-6.3-Astra', 'GPT-6.2-Sol', 'GPT-6.2-Astra', 'GPT-6.1 Terra', 'GPT-6.1-Sol', 'GPT-6-Astra',
    'GPT-6-Sol', 'GPT-6-Luna', 'GPT-5.6-Luna']);
  const astra = catalog.models[0];
  // Codex's picker: Low … Extra high, Persistent, then Max and Ultra under "More reasoning…" (screens-real/model-efforts.txt).
  assert.deepEqual(astra.efforts, ['low', 'medium', 'high', 'xhigh', 'persistent', 'max', 'ultra']);
  assert.equal(astra.defaultEffort, 'low');
  assert.equal(astra.effortNotes?.persistent, 'Keep working on long-running tasks');
  assert.deepEqual(effortsFor(catalog, 'gpt-6.2-sol'), ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
  assert.deepEqual(effortsFor(catalog, 'gpt-6-luna'), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(catalog.defaults, { model: 'gpt-6.3-astra', settingModel: 'gpt-6.3-astra', effort: 'xhigh' });
  assert.deepEqual([catalog.version, catalog.codex?.route, catalog.codex?.source, catalog.codex?.serviceTier], ['0.177.3', 'subscription', 'cache', 'default']);
  assert.deepEqual(catalog.codex?.context['gpt-6.2-sol'], { window: 500_000, percent: 95 });
  assert.equal(defaultEffortFor(catalog), 'xhigh');
  assert.equal(defaultEffortFor(catalog, 'gpt-6-sol'), 'xhigh');
  // A model that does not take the configured level starts at its own default.
  const persistent = codexModelCatalog(output({ user: codexConfigLines('k\tmodel_reasoning_effort\t"persistent"') }));
  assert.deepEqual([defaultEffortFor(persistent), defaultEffortFor(persistent, 'gpt-6-sol')], ['persistent', 'medium']);
  const unset = codexModelCatalog(output());
  assert.deepEqual(unset.defaults, { model: 'gpt-6.3-astra' }, 'no model configured: the first listed, as Codex picks');
  assert.equal(defaultEffortFor(unset, 'gpt-6-sol'), 'medium');
});

test('the configured model hidden from the picker: not listed, its context still known', { skip: posix }, () => {
  const catalog = codexModelCatalog(output({ user: codexConfigLines('k\tmodel\t"gpt-5.6-sol"\nk\tmodel_context_window\t1_000_000\nk\tmodel_auto_compact_token_limit\t300000') }));
  assert.equal(catalog.models.some(row => row.value === 'gpt-5.6-sol'), false);
  assert.deepEqual(catalog.defaults, { model: 'gpt-5.6-sol' });
  // model_context_window is capped at max_context_window (872,000).
  assert.deepEqual(catalog.codex?.context['gpt-5.6-sol'], { window: 872_000, percent: 95, autoCompactLimit: 300_000, configured: true });
});

test('the sign-in and provider: a gateway lists the built-in (or its own) catalog, an API key only what the API takes', { skip: posix }, () => {
  assert.equal(codexRoute('openai', 'chatgpt'), 'subscription');
  assert.equal(codexRoute('openai', 'apikey'), 'api');
  assert.equal(codexRoute('openai', 'none'), 'signed-out');
  assert.equal(codexRoute('openai', 'other'), 'unknown');
  assert.equal(codexRoute('api-router', 'chatgpt'), 'gateway');
  assert.equal(codexRoute('ollama', 'none'), 'gateway');
  const bundled = { source: 'bundled' as const, path: '-', signature: 'codex-cli_0.177.3', rows: rowsOf('bundled.json') };
  // A custom provider: never the account's cache, even when one is there.
  const gateway = codexModelCatalog(output({ user: codexConfigLines('k\tmodel_provider\t"api-router"'), catalogs: [...output().catalogs, bundled] }));
  assert.deepEqual([gateway.codex?.route, gateway.codex?.source, gateway.codex?.provider], ['gateway', 'bundled', 'api-router']);
  assert.ok(gateway.models.some(row => row.value === 'gpt-5.5'), 'the built-in catalog has gpt-5.5, the account\'s cache does not');
  // Its own catalog file replaces both.
  const own = { source: 'catalog-json' as const, path: '/home/user/catalog.json', signature: '3-4', rows: [codexModelRow('{"slug":"gw-model","display_name":"GW","visibility":"list"}')!] };
  const custom = codexModelCatalog(output({ user: codexConfigLines('k\tmodel_provider\t"gw"\nk\tmodel_catalog_json\t"~/catalog.json"'), catalogs: [own] }));
  assert.deepEqual([custom.codex?.source, custom.models.map(row => row.value)], ['catalog-json', ['gw-model']]);
  // An API key: rows the API does not take are left out.
  const api = codexModelCatalog(output({ login: 'apikey', catalogs: [{ ...bundled, rows: [codexModelRow('{"slug":"a","visibility":"list"}')!,
    codexModelRow('{"slug":"b","visibility":"list","supported_in_api":false}')!] }] }));
  assert.deepEqual([api.codex?.route, api.models.map(row => row.value)], ['api', ['a']]);
  assert.throws(() => codexModelCatalog(output({ catalogs: [] })), /Codex CLI could not/u);
});

const SAMPLE_CONFIG = `# Lectern reads a few top-level keys only.
model = "gpt-6.3-astra"   # trailing comment
"model_reasoning_effort" = 'xhigh'
service_tier = "default"
model_context_window = 400_000
approvals_reviewer = "auto_review"
experimental_bearer_token = "sk-secret-value"

[model_providers.api-router]
name = "Router"
model = "never-read"
env_key = "ROUTER_KEY"
http_headers = { "Authorization" = "Bearer secret" }

[projects."/home/user/project"]
trust_level = "trusted"

[projects."/home/user/other"]
trust_level = "trusted"

[projects.'/home/user/untrusted']
trust_level = "untrusted"

[tui]
status_line = ["model"]
`;

test('the configuration filter prints only the keys Lectern reads, and the trust of the folders asked about', { skip: posix }, () => {
  const text = awk(CODEX_CONFIG_AWK, SAMPLE_CONFIG, { keys: CODEX_CONFIG_KEYS.join(',') }, { LECTERN_CODEX_DIRS: '/home/user/project\n/home/user/untrusted' });
  assert.equal(text, 'k\tmodel\t"gpt-6.3-astra"\nk\tmodel_reasoning_effort\t\'xhigh\'\nk\tservice_tier\t"default"\nk\tmodel_context_window\t400_000\n'
    + 't\t/home/user/project\t"trusted"\nt\t/home/user/untrusted\t"untrusted"\n');
  // Tokens, secrets and other folders' paths stay on the machine.
  assert.doesNotMatch(text, /secret|Router|never-read|other|auto_review/u);
  assert.deepEqual(codexConfigLines(text), { values: { model: 'gpt-6.3-astra', model_reasoning_effort: 'xhigh', service_tier: 'default', model_context_window: 400_000 },
    trust: { '/home/user/project': 'trusted', '/home/user/untrusted': 'untrusted' } });
});

test('TOML values: basic strings with escapes, literal strings, integers with underscores', () => {
  assert.equal(tomlValue('"a\\"b\\\\c\\u00e9\\U0001F600"'), 'a"b\\cé😀');
  assert.equal(tomlValue("'C:\\path'"), 'C:\\path');
  assert.equal(tomlValue('272_000'), 272_000);
  assert.equal(tomlValue('true'), 'true');
});

test('the layers: config.toml, the profile over it, trusted project layers over both (a project sets no provider)', () => {
  const lines = (text: string) => codexConfigLines(text);
  const config = codexConfig({
    user: lines('k\tmodel\t"a"\nk\tmodel_provider\t"gw"\nk\tmodel_auto_compact_token_limit\t100000\nt\t/repo\t"trusted"\nt\t/repo/untrusted\t"untrusted"'),
    profile: lines('k\tmodel_reasoning_effort\t"high"\nk\tmodel\t"b"'),
    root: '/repo',
    layers: [{ dir: '/repo', lines: lines('k\tmodel\t"c"\nk\tmodel_provider\t"evil"') },
      { dir: '/repo/sub', lines: lines('k\tservice_tier\t"fast"') },
      { dir: '/repo/untrusted', lines: lines('k\tmodel\t"d"') }],
  });
  // /repo/sub has no trust of its own: the project root's applies.
  assert.deepEqual(config, { model: 'c', effort: 'high', serviceTier: 'fast', provider: 'gw', autoCompactLimit: 100_000, projects: ['/repo', '/repo/sub'], untrusted: ['/repo/untrusted'] });
  assert.equal(codexConfig({ user: lines('k\tprofile\t"work"'), profile: empty, root: '', layers: [] }).legacyProfile, 'work');
  assert.deepEqual(codexConfig({ user: empty, profile: empty, root: '', layers: [{ dir: '/x', lines: lines('k\tmodel\t"x"') }] }),
    { provider: 'openai', projects: [], untrusted: ['/x'] }, 'no project root and no trust: not applied');
});

/** A machine with a stub codex (its version, `login status` as `login` prints it, the built-in catalog fixture). */
function machine(login = 'API key configured - sk-proj-abcd****wxyz') {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'lectern-codex-models-')));
  const home = path.join(root, 'home'), codexHome = path.join(home, '.codex'), bin = path.join(root, 'bin', 'codex');
  for (const dir of [codexHome, path.dirname(bin), path.join(root, 'repo', '.git'), path.join(root, 'repo', '.codex'), path.join(root, 'repo', 'sub dir', '.codex')])
    mkdirSync(dir, { recursive: true });
  writeFileSync(bin, `#!/bin/sh
case "$1 $2" in
  ('--version '*) echo 'codex-cli 0.177.3' ;;
  ('login status') printf '%s\\n' ${JSON.stringify(login)} 'Second line' >&2; exit 0 ;;
  ('debug models') cat ${JSON.stringify(fixturePath('bundled.json'))} ;;
  (*) exit 2 ;;
esac
`);
  chmodSync(bin, 0o755);
  writeFileSync(path.join(codexHome, 'models_cache.json'), readFileSync(fixturePath('models-cache.json')));
  writeFileSync(path.join(codexHome, 'config.toml'), `model = "gpt-6.3-astra"\nmodel_reasoning_effort = "xhigh"\n[projects."${root}/repo"]\ntrust_level = "trusted"\n`);
  writeFileSync(path.join(codexHome, 'work.config.toml'), 'model_reasoning_effort = "high"\n');
  writeFileSync(path.join(root, 'repo', '.codex', 'config.toml'), 'model = "gpt-6.2-sol"\nmodel_provider = "ignored"\n');
  writeFileSync(path.join(root, 'repo', 'sub dir', '.codex', 'config.toml'), 'model_auto_compact_token_limit = 200000\n');
  const run = (options: Partial<Parameters<typeof codexModelsScript>[0]> = {}, env: Record<string, string> = {}) => {
    const result = spawnSync('/bin/sh', ['-c', codexModelsScript({ command: bin, cwd: path.join(root, 'repo', 'sub dir'), ...options })],
      { encoding: 'utf8', env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, LANG: 'C', ...env } });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  return { root, home, codexHome, run, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('the target command: CODEX_HOME, the sign-in in one word, the layers, the cache read once and then by signature', { skip: posix }, () => {
  const box = machine();
  try {
    const stdout = box.run({ profile: 'work' });
    assert.doesNotMatch(stdout, /sk-proj|Second line|trust_level/u, 'the key\'s visible part and the rest of `login status` stay on the machine');
    const read = parseCodexModelsOutput(stdout);
    assert.deepEqual([read.home, read.version, read.login, read.root], [box.codexHome, '0.177.3', 'apikey', path.join(box.root, 'repo')]);
    assert.deepEqual(read.layers.map(layer => layer.dir), [path.join(box.root, 'repo'), path.join(box.root, 'repo', 'sub dir')]);
    assert.deepEqual(read.catalogs.map(item => [item.source, item.path, item.rows?.length]), [['cache', path.join(box.codexHome, 'models_cache.json'), 13]]);
    const catalogs = new CodexCatalogs();
    const catalog = codexModelCatalog(catalogs.resolve('local', read));
    // The project's model over config.toml's, the profile's level, the sub folder's limit; the project's provider ignored.
    assert.deepEqual(catalog.defaults, { model: 'gpt-6.2-sol', settingModel: 'gpt-6.2-sol', effort: 'high' });
    assert.deepEqual([catalog.codex?.route, catalog.codex?.provider, catalog.codex?.context['gpt-6.2-sol']],
      ['api', 'openai', { window: 500_000, percent: 95, autoCompactLimit: 200_000, configured: true }]);
    // Read again unchanged: `=` in place of the rows, filled in from the first read.
    const again = box.run({ profile: 'work', known: catalogs.known('local') });
    assert.match(again, /\n=$/u);
    assert.ok(again.length < stdout.length / 4);
    assert.deepEqual(codexModelCatalog(catalogs.resolve('local', parseCodexModelsOutput(again)), catalog.observedAt), catalog);
    // The cache rewritten: read in full again.
    writeFileSync(path.join(box.codexHome, 'models_cache.json'), readFileSync(fixturePath('models-cache.json'), 'utf8').replace('"priority": 1,', '"priority": 99,'));
    const changed = parseCodexModelsOutput(box.run({ profile: 'work', known: catalogs.known('local') }));
    assert.equal(changed.catalogs[0].rows?.length, 13);
    assert.equal(codexModelCatalog(catalogs.resolve('local', changed)).models.at(-1)?.value, 'gpt-6.3-astra');
  } finally { box.cleanup(); }
});

test('the target command: a gateway reads the built-in catalog, not the cache; no cache falls back to it; CODEX_HOME', { skip: posix }, () => {
  const box = machine('Not logged in');
  try {
    writeFileSync(path.join(box.codexHome, 'config.toml'), 'model_provider = "api-router"\n[model_providers.api-router]\nbase_url = "https://gw.example/v1"\n');
    const gateway = parseCodexModelsOutput(box.run());
    assert.deepEqual(gateway.catalogs.map(item => [item.source, item.signature, item.rows?.length]), [['bundled', 'codex-cli_0.177.3', 15]]);
    assert.doesNotMatch(Buffer.from(box.run()).toString(), /gw\.example/u);
    const catalogs = new CodexCatalogs();
    const listed = codexModelCatalog(catalogs.resolve('ssh', gateway));
    assert.deepEqual([listed.codex?.route, listed.codex?.source], ['gateway', 'bundled']);
    // The same version again: the built-in catalog is not run, its rows come from the first read.
    const again = parseCodexModelsOutput(box.run({ known: catalogs.known('ssh') }));
    assert.equal(again.catalogs[0].rows, undefined);
    assert.deepEqual(codexModelCatalog(catalogs.resolve('ssh', again), listed.observedAt), listed);
    // The built-in provider but no cache yet (a fresh sign-in): the built-in catalog.
    writeFileSync(path.join(box.codexHome, 'config.toml'), '');
    rmSync(path.join(box.codexHome, 'models_cache.json'));
    const fresh = codexModelCatalog(parseCodexModelsOutput(box.run()));
    assert.deepEqual([fresh.codex?.route, fresh.codex?.source], ['signed-out', 'bundled']);
    // CODEX_HOME elsewhere: that one's files, and a fresh memo.
    const elsewhere = path.join(box.root, 'other-home');
    mkdirSync(elsewhere);
    writeFileSync(path.join(elsewhere, 'models_cache.json'), readFileSync(fixturePath('models-cache.json')));
    const moved = parseCodexModelsOutput(box.run({ known: catalogs.known('ssh') }, { CODEX_HOME: elsewhere }));
    assert.deepEqual([moved.home, moved.catalogs.map(item => [item.source, item.rows?.length])], [elsewhere, [['cache', 13]]]);
    assert.equal(codexModelCatalog(catalogs.resolve('ssh', moved)).codex?.home, elsewhere);
  } finally { box.cleanup(); }
});

test('a model_catalog_json that is missing: the next source is read instead; a bad profile name is refused', { skip: posix }, () => {
  const box = machine('Logged in using ChatGPT');
  try {
    writeFileSync(path.join(box.codexHome, 'config.toml'), 'model_catalog_json = "~/missing.json"\n');
    const read = parseCodexModelsOutput(box.run());
    assert.deepEqual(read.catalogs.map(item => [item.source, item.signature, item.rows?.length]),
      [['catalog-json', undefined, 0], ['cache', read.catalogs[1].signature, 13]]);
    assert.equal(read.catalogs[0].path, path.join(box.home, 'missing.json'));
    assert.equal(codexModelCatalog(read).codex?.source, 'cache');
    assert.throws(() => codexModelsScript({ command: 'codex', profile: '../x' }), /profile/u);
  } finally { box.cleanup(); }
});

test('a real Codex CLI: its own catalog file with a custom provider; a fresh ChatGPT sign-in lists the built-in catalog', { skip: skipWithoutCodex, timeout: 120_000 }, async () => {
  for (const mode of ['provider', 'chatgpt'] as const) {
    const world = await codexWorld({ mode, apply: false, effort: 'high' });
    try {
      const { sandbox } = world;
      const result = spawnSync('/bin/sh', ['-c', codexModelsScript({ command: sandbox.binary, cwd: sandbox.work })],
        { encoding: 'utf8', env: sandbox.launchEnv, timeout: 60_000 });
      assert.equal(result.status, 0, result.stderr);
      const read = parseCodexModelsOutput(result.stdout);
      assert.equal(read.home, sandbox.codexHome);
      assert.match(read.version ?? '', /^\d+\.\d+\.\d+/u);
      const catalog = codexModelCatalog(read);
      if (mode === 'provider') {
        assert.deepEqual([read.login, catalog.codex?.route, catalog.codex?.source, catalog.codex?.provider], ['none', 'gateway', 'catalog-json', 'fake']);
        assert.deepEqual(catalog.models.map(row => [row.value, row.efforts.join(',')]), [['gpt-fake', 'low,medium,high'], ['gpt-fake-mini', 'low,medium'],
          ['gpt-fake-code', 'low,medium,high,xhigh']]);
        assert.deepEqual(catalog.defaults, { model: 'gpt-fake', settingModel: 'gpt-fake', effort: 'high' });
      } else {
        // `codex login status` and `codex debug models --bundled` neither go online nor refresh the sign-in.
        assert.deepEqual([read.login, catalog.codex?.route, catalog.codex?.source], ['chatgpt', 'subscription', 'bundled']);
        assert.ok(catalog.models.some(row => row.efforts.includes('persistent')));
      }
      assert.deepEqual(world.fake.requests, []);
      assert.deepEqual(world.fake.others, []);
    } finally { assert.deepEqual(await world.cleanup(), []); }
  }
});

test('the level menus: Codex\'s words for each level, Persistent marked long-running, Max and Ultra faster on quota', { skip: posix }, () => {
  const catalog = codexModelCatalog(output({ user: codexConfigLines('k\tmodel\t"gpt-6.3-astra"') }));
  const astra = catalog.models[0];
  assert.equal(effortDescription(astra, 'persistent'), 'Long-running: a turn can last for hours; Codex waits and checks again, and keeps following up after it answers. A message sent meanwhile waits until the turn ends: "Send queue now" steers it in at once, and Stop ends the turn · Keep working on long-running tasks');
  assert.equal(effortDescription(astra, 'max'), 'Uses up quota faster · Maximum reasoning depth for the hardest problems');
  assert.equal(effortDescription(astra, 'low'), 'Fast responses with lighter reasoning');
  setLocale('zh-CN');
  try { assert.match(effortDescription(astra, 'persistent')!, /^长时间运行：/u); } finally { setLocale('en'); }
  // Claude Code's and Antigravity CLI's rows describe no level.
  assert.equal(effortDescription({ value: 'opus', label: 'Opus', efforts: ['low', 'max'] }, 'max'), undefined);
  // The running conversation's menu (the status line's model and level): its levels with their words, the current one marked.
  const cache = new SessionSettingsCache();
  const handle = cache.observe('target', 'thread', '%1', true, 9)!;
  const entry: CatalogEntry = { catalog, generation: 0, rowIds: catalog.models.map((_, index) => `row-${index}`),
    effortIds: Object.fromEntries(EFFORT_LEVELS.map(level => [level, `effort-${level}`])) as Record<EffortLevel, string> };
  const state = cache.state(handle, entry, { sessionId: 'thread', modelId: 'gpt-6.3-astra', modelName: 'GPT-6.3-Astra', effort: 'xhigh' })!;
  assert.deepEqual(state.menus.model!.options.filter(option => option.current).map(option => option.label), ['GPT-6.3-Astra']);
  assert.deepEqual(state.menus.effort!.options.map(option => [option.label, option.current]), [['low', false], ['medium', false], ['high', false],
    ['xhigh', true], ['persistent', false], ['max', false], ['ultra', false]]);
  assert.match(state.menus.effort!.options.find(option => option.label === 'persistent')!.description!, /^Long-running: .* · Keep working on long-running tasks$/u);
});
