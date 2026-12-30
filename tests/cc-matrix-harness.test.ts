import test from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error The compatibility matrix scripts are plain ES modules.
import { selectVersions, resolveVersions } from '../scripts/cc-matrix/versions.mjs';
// @ts-expect-error The compatibility matrix scripts are plain ES modules.
import { FEATURES, SCENARIOS } from '../scripts/cc-matrix/scenarios.mjs';
// @ts-expect-error The compatibility matrix scripts are plain ES modules.
import { matrixJobs, matrixOptions, selectScenarios } from '../scripts/cc-matrix/plan.mjs';
// @ts-expect-error The compatibility matrix scripts are plain ES modules.
import { defaultSeconds, parseShard, scenarioPlan, shardScenarios, splitScenarios } from '../scripts/cc-matrix/shards.mjs';
// @ts-expect-error The compatibility matrix scripts are plain ES modules.
import { mergeRuns, recordScenario, renderMarkdown, runFailed } from '../scripts/cc-matrix/report.mjs';
// @ts-expect-error The compatibility matrix scripts are plain ES modules.
import { cacheTtls, startFakeApi } from '../scripts/cc-matrix/fake-api.mjs';

test('compatibility matrix: the stable, latest and next dist-tags, each release once', () => {
  const published = ['2.1.330', '2.1.332', '2.1.337', '2.1.341', '2.2.0-beta.1'];
  assert.deepEqual(selectVersions(published, { next: '2.1.341', stable: '2.1.332', latest: '2.1.337' }), ['2.1.332', '2.1.337', '2.1.341']);
  // Two tags on one release: it runs once.
  assert.deepEqual(selectVersions(published, { stable: '2.1.337', latest: '2.1.337', next: '2.1.337' }), ['2.1.337']);
  // A pre-release, an unpublished version or a missing tag is left out; other tags are not followed.
  assert.deepEqual(selectVersions(published, { stable: '2.1.330', latest: '2.1.399', next: '2.2.0-beta.1', canary: '2.1.341' }), ['2.1.330']);
});

test('matrix workers reuse the selected registry snapshot and reject releases outside it', async () => {
  const distTags = { stable: '2.1.329', latest: '2.1.352', next: '2.1.352' };
  const versions = [distTags.stable, distTags.latest];
  const catalog = JSON.stringify({ distTags, versions });
  assert.deepEqual(await resolveVersions({ list: '', catalog }), { versions, distTags, explicit: false });
  assert.deepEqual(await resolveVersions({ list: 'latest,next,2.1.352', catalog }), {
    versions: [distTags.latest], distTags, explicit: true,
  });
  await assert.rejects(resolveVersions({ list: '2.1.360', catalog }), /not published/);
  await assert.rejects(resolveVersions({ list: 'constructor', catalog }), /Not a release/);
});

type Scenario = { id: string; sandboxPhase?: string };
const ids = (list: Scenario[]) => list.map(scenario => scenario.id);

test('matrix selections never pay for empty shards and reject misspellings before looking up releases', () => {
  assert.equal(matrixJobs().length, 2);
  assert.deepEqual(matrixJobs('btw').map(Object.keys), [['btw']]);
  assert.deepEqual(matrixJobs('new-chat,trust').map(Object.keys), [['new-chat', 'trust']]);
  assert.deepEqual(matrixJobs('btw,new-chat').map(Object.keys), [['new-chat'], ['btw']]);
  assert.deepEqual(ids(selectScenarios('trust, new-chat')), ['new-chat', 'trust']);
  for (const text of ['trust,unknown', 'btw,btw']) assert.throws(() => selectScenarios(text));
  for (const args of [['--instaled'], ['--versions'], ['--scenarios', ''], ['--installed', '--versions', 'latest'],
    ['--shard', '1/2', '--shard', '2/2'], ['--version-timeout', '0'], ['--version-timeout', 'bad']]) {
    assert.throws(() => matrixOptions(args, {}));
  }
  assert.throws(() => matrixOptions(['--installed'], { CC_MATRIX_CATALOG: '{}' }));
  assert.equal(matrixOptions(['--installed', '--version-timeout', '10'], {}).installed, true);
});

test('every matrix check has a single owner and a visible row, including versions with extra result keys', () => {
  const owned = [...SCENARIOS.flatMap((s: { features: string[] }) => s.features), 'isolation', 'cleanup'];
  assert.equal(new Set(owned).size, owned.length);
  assert.deepEqual(ids(FEATURES).sort(), owned.sort());
  const features = Object.fromEntries([...owned, 'from-another-version'].map(id => [id, { status: 'pass' }]));
  const md = renderMarkdown({ runs: [{ version: '2.1.341', features }] }, FEATURES);
  assert.equal(md.split('\n').filter((line: string) => line.includes('✅ pass')).length, owned.length + 1);
  assert.ok(md.includes('from-another-version'));
});

test('a matrix check must run or explicitly record why the release lacks that feature', () => {
  const scenario = { id: 'partial', features: ['a', 'b'] };
  const a = { status: 'pass' }, b = { status: 'skip', reason: 'unavailable on this release' };
  const run = { features: {}, scenarios: {} };
  recordScenario(run, scenario, { a }, 1);
  assert.ok(runFailed(run));
  assert.deepEqual(run.features, { a, b: { status: 'fail', error: 'declared check did not run' } });
  recordScenario(run, scenario, { a, b }, 2);
  assert.equal(runFailed(run), false);
  recordScenario(run, scenario, { a, b }, 3, Error('late error'));
  assert.ok(runFailed(run));
  assert.deepEqual(run.scenarios, { partial: { ms: 3, ok: false, error: 'late error' } });
});

test('a scenario failure after the last check still fails the release and the report', () => {
  const run = { version: '2.1.341', features: { a: { status: 'pass' } },
    scenarios: { late: { ms: 5, ok: false, error: 'failed after check' } } };
  assert.ok(runFailed(run));
  const md = renderMarkdown({ runs: [run] });
  assert.doesNotMatch(md, /ok \(1 pass\)/);
  assert.match(md, /failed after check/);
});

test('compatibility matrix shards: every scenario once, in its order, both halves about as long', () => {
  const [first, second] = splitScenarios(SCENARIOS) as { scenarios: Scenario[]; seconds: number }[];
  assert.deepEqual([...ids(first.scenarios), ...ids(second.scenarios)].sort(), ids(SCENARIOS).sort(), 'together they are the full list');
  assert.equal(ids(first.scenarios).filter(id => ids(second.scenarios).includes(id)).length, 0, 'no scenario in both');
  for (const shard of [first, second]) assert.deepEqual(ids(shard.scenarios), ids(SCENARIOS).filter((id: string) => ids(shard.scenarios).includes(id)), 'the usual order');
  // By the measured times the halves are within 15 % of each other (a scenario added since counts a minute).
  const measured = splitScenarios(SCENARIOS.filter((scenario: Scenario) => scenario.id in scenarioPlan)) as { seconds: number }[];
  assert.ok(Math.abs(measured[0].seconds - measured[1].seconds) < 0.15 * Math.max(measured[0].seconds, measured[1].seconds), JSON.stringify(measured.map(m => m.seconds)));
  // The first shard runs main from its start as a whole run does (one-time notices land where they always did),
  // through interrupt-restore; each other phase runs whole in one shard.
  const phase = (scenario: Scenario) => scenario.sandboxPhase ?? 'main';
  const main = ids(SCENARIOS.filter((scenario: Scenario) => phase(scenario) === 'main'));
  const firstMain = ids(first.scenarios.filter(scenario => phase(scenario) === 'main'));
  assert.deepEqual(firstMain, main.slice(0, firstMain.length));
  assert.ok(firstMain.includes('interrupt-restore'));
  for (const name of new Set<string>(SCENARIOS.map(phase))) {
    if (name !== 'main') assert.equal(new Set([first, second].filter(shard => shard.scenarios.some(scenario => phase(scenario) === name))).size, 1, name);
  }
  // dialog-hooks turns the recording hooks off again: still the last scenario of its shard.
  assert.equal(ids(second.scenarios).at(-1), 'dialog-hooks');
  assert.deepEqual(ids(shardScenarios(SCENARIOS, parseShard('2/2')).scenarios), ids(second.scenarios));
  assert.deepEqual(ids(shardScenarios(SCENARIOS, parseShard('1/1')).scenarios), ids(SCENARIOS));
  assert.deepEqual(ids(shardScenarios(SCENARIOS, undefined).scenarios), ids(SCENARIOS));
  for (const bad of ['0/2', '3/2', '1/3', '2', 'x/y']) assert.throws(() => parseShard(bad), /--shard/);
});

test('compatibility matrix shards: a scenario not in the table still gets exactly one shard', () => {
  const list: Scenario[] = [{ id: 'x-first' }, { id: 'new-chat' }, { id: 'x-main-early' }, { id: 'interrupt-restore' }, { id: 'btw' }, { id: 'x-main-late' },
    { id: 'rewind-choices', sandboxPhase: 'rewind' }, { id: 'x-rewind', sandboxPhase: 'rewind' }, { id: 'bypass', sandboxPhase: 'bypass' },
    { id: 'x-own-phase', sandboxPhase: 'brand-new' }];
  const [first, second] = splitScenarios(list) as { scenarios: Scenario[]; seconds: number }[];
  // The shard of the scenario of its phase just before it (after it, when first); a phase of its own: the lighter shard.
  assert.deepEqual(ids(first.scenarios), ['x-first', 'new-chat', 'x-main-early', 'interrupt-restore', 'rewind-choices', 'x-rewind']);
  assert.deepEqual(ids(second.scenarios), ['btw', 'x-main-late', 'bypass', 'x-own-phase']);
  const seconds = (id: string) => scenarioPlan[id][1];
  assert.equal(first.seconds, seconds('new-chat') + seconds('interrupt-restore') + seconds('rewind-choices') + 3 * defaultSeconds);
  assert.equal(second.seconds, seconds('btw') + seconds('bypass') + 2 * defaultSeconds);
});

test('compatibility matrix report: the shards of a release merge into one run, a missing one fails it', () => {
  const shard = (index: number, features: Record<string, object>, extra = {}) => ({ version: '2.1.341', tags: ['next'], shard: { index, count: 2 }, features,
    scenarios: { [`s${index}`]: { ms: 1000 * index, ok: true } }, notes: {}, durationMs: 60_000 * index, api: { requests: index, kinds: { main: index }, unknown: [], externalHosts: [] }, nudges: [], leftovers: [], ...extra });
  const pass = { status: 'pass' }, fail = { status: 'fail', error: 'boom' };
  const [run] = mergeRuns([shard(2, { b: pass, isolation: pass, cleanup: fail }), shard(1, { a: pass, isolation: pass, cleanup: pass })]);
  assert.deepEqual(Object.keys(run.features).sort(), ['a', 'b', 'cleanup', 'isolation']);
  assert.equal(run.features.cleanup.status, 'fail', 'a failure in either shard fails the row');
  assert.deepEqual([run.durationMs, run.api.requests, run.api.kinds.main, Object.keys(run.scenarios)], [120_000, 3, 3, ['s1', 's2']]);
  assert.ok(runFailed(run));
  const [whole] = mergeRuns([shard(1, { a: pass, isolation: pass, cleanup: pass }), shard(2, { b: pass, isolation: pass, cleanup: pass })], { versions: ['2.1.341'], shards: 2 });
  assert.equal(runFailed(whole), false);
  assert.match(renderMarkdown({ generatedAt: 'now', platform: 'linux-x64', appVersion: '0', runs: [whole] }), /\| 2\.1\.341 \| ok \(4 pass\) \| 120 s \(1\/2 60 s, 2\/2 120 s\)/);
  // One shard reported nothing (its job timed out), another release nothing at all.
  const [half, none] = mergeRuns([shard(1, { a: pass, isolation: pass, cleanup: pass })], { versions: ['2.1.341', '2.1.332'], shards: 2 });
  assert.match(half.error, /shard 2\/2 reported nothing/);
  assert.ok(runFailed(half) && runFailed(none));
  assert.equal(none.version, '2.1.332');
  // A run without shards (a local run, an older report) stays as it was.
  const local = { version: '2.1.337', features: { a: pass }, scenarios: {}, durationMs: 5 };
  assert.equal(mergeRuns([local])[0], local);
});

test('CI compares the actual scenario and feature keys against the selected plan per job', () => {
  const plan = matrixJobs('new-chat,btw') as Record<string, string[]>[];
  const parts = plan.map((checks, i) => ({
    version: '2.1.341', shard: { index: i + 1, count: plan.length },
    scenarios: Object.fromEntries(Object.keys(checks).map(id => [id, { ok: true }])),
    features: Object.fromEntries([...Object.values(checks).flat(), 'isolation', 'cleanup'].map(id => [id, { status: 'pass' }])),
  }));
  const merge = (change: object) => mergeRuns([{ ...parts[0], ...change }, parts[1]], { plan })[0];
  assert.equal(runFailed(merge({})), false);
  assert.match(merge({ scenarios: {} }).error, /missing scenario: new-chat/);
  assert.match(merge({ features: {} }).error, /missing feature: model-catalog/);
  assert.match(merge({ features: { ...parts[0].features, cleanup: { status: 'skip' } } }).error, /did not pass cleanup/);
  assert.match(merge({ features: { ...parts[0].features, extra: { status: 'pass' } } }).error, /unexpected feature: extra/);
  assert.throws(() => mergeRuns(parts, { plan: [{}] }));
  const [single] = mergeRuns([{ ...parts[1], shard: undefined }], { plan: matrixJobs('btw') });
  assert.equal(runFailed(single), false);
});

test('matrix merges reject duplicate, mistagged or inconsistent jobs without adding duplicate metrics', () => {
  const version = '2.1.341', expected = { versions: [version], shards: 2 };
  const part = (index: number, count = 2, id = 's' + index) => ({ version, shard: { index, count },
    features: { [id]: { status: 'pass' } }, scenarios: { [id]: { ok: true, ms: 2 } }, api: { requests: 10 } });
  const [twice] = mergeRuns([part(1), part(2), part(1)], expected);
  assert.ok(runFailed(twice));
  assert.equal(twice.api.requests, 20);
  for (const input of [[part(1, 1)], [part(0), part(1), part(2)], [part(1), part(2, 3)],
    [part(1), part(2, 2, 's1')], [part(1), { ...part(2), version: '2.1.337' }]]) {
    assert.ok(mergeRuns(input, expected).every(runFailed), JSON.stringify(input));
  }
  assert.ok(runFailed({ features: { a: { status: 'not-covered' } } }));
  assert.ok(runFailed({ features: { a: { status: 'unexpected' } } }));
});

test('compatibility matrix fake API: the marker picks the script, the step follows the tool loop', async () => {
  const api = await startFakeApi();
  try {
    api.script('loop', ({ step }: { step: number }) => step === 0 ? { blocks: [{ type: 'tool_use', name: 'Bash', input: { command: 'true' } }] } : { text: 'finished' });
    const ask = async (messages: unknown[]) => {
      const response = await fetch(`${api.url}/v1/messages`, { method: 'POST', body: JSON.stringify({ model: 'm', stream: true, tools: [{ name: 'Agent' }, { name: 'Bash' }], messages }) });
      return response.text();
    };
    const first = await ask([{ role: 'user', content: 'go ccm:loop' }]);
    assert.match(first, /"name":"Bash"/);
    assert.match(first, /"stop_reason":"tool_use"/);
    const second = await ask([{ role: 'user', content: 'go ccm:loop' }, { role: 'assistant', content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] }]);
    assert.match(second, /finished/);
    assert.deepEqual(api.requests.map((r: { script: string; step: number }) => [r.script, r.step]), [['loop', 0], ['loop', 1]]);
    // A task notification's <summary> tag is not the compaction prompt.
    const note = await ask([{ role: 'user', content: '<task-notification><summary>done</summary></task-notification>' }]);
    assert.doesNotMatch(note, /Primary Request/);
    // 2.1.346's rewind "Summarize from here": only its closing reminder says what it is, while it names a scripted
    // prompt (answered with that script's tool call it failed: "Couldn't summarize").
    const from = await ask([{ role: 'user', content: 'go ccm:loop' }, { role: 'user', content: 'Your summary replaces everything from there to the end.\n\n'
      + 'REMINDER: Do NOT call any tools. Respond with plain text only \u2014 a <summary> block. Tool calls will be rejected and you will fail the task.' }]);
    assert.match(from, /Primary Request/);
    assert.doesNotMatch(from, /"name":"Bash"/);
    const models = await fetch(`${api.url}/v1/models`).then(r => r.json());
    assert.ok(models.data.length > 1);
    assert.equal(api.external.length, 0);
  } finally { await api.close(); }
});

test('compatibility matrix fake API: the prompt-cache lifetimes a request asks for', () => {
  const ephemeral = (ttl?: string) => ({ type: 'ephemeral', ...(ttl && { ttl }) });
  assert.deepEqual(cacheTtls({ messages: [{ role: 'user', content: 'no markers' }] }), []);
  // A marker without a ttl is the API's default five minutes.
  assert.deepEqual(cacheTtls({ system: [{ type: 'text', text: 's', cache_control: ephemeral() }] }), ['5m']);
  assert.deepEqual(cacheTtls({
    system: [{ type: 'text', text: 's', cache_control: ephemeral('1h') }],
    tools: [{ name: 'Bash', cache_control: ephemeral('1h') }],
    messages: [{ role: 'user', content: [{ type: 'text', text: 'q', cache_control: ephemeral('5m') }] }],
  }), ['1h', '5m']);
});

test('compatibility matrix fake API: the safety check can be answered or failed in each way', async () => {
  const api = await startFakeApi();
  try {
    const check = (action: string) => fetch(`${api.url}/v1/messages`, { method: 'POST', body: JSON.stringify({ model: 'm', max_tokens: 64,
      system: 'You are a security monitor for autonomous AI coding agents.', messages: [{ role: 'user', content: `<transcript>\nBash ${action}\n</transcript>` }] }) });
    const plans: Record<string, object> = { status: { status: 529, errorType: 'overloaded_error' }, reset: { reset: true }, hang: { hangMs: 150 }, refused: { refuseMs: 400 } };
    api.script('@classifier', ({ action, answer }: { action: string; answer: () => string }) => plans[action.split(' ')[1]] ?? { text: answer() });
    assert.match(await (await check('fine')).text(), /<severity>0<\/severity>/);
    const overloaded = await check('status');
    assert.equal(overloaded.status, 529);
    assert.equal((await overloaded.json()).error.type, 'overloaded_error');
    await assert.rejects(check('reset'));
    await assert.rejects(check('hang'));
    await assert.rejects(check('refused'));
    // Meanwhile new connections are refused; then the same address answers again.
    await assert.rejects(fetch(`${api.url}/v1/models`), (error: Error & { cause?: { code?: string } }) => error.cause?.code === 'ECONNREFUSED');
    await new Promise(resolve => setTimeout(resolve, 600));
    assert.ok((await fetch(`${api.url}/v1/models`)).ok);
    assert.deepEqual(api.requests.filter((r: { kind: string }) => r.kind === 'classifier').map((r: { failed?: unknown }) => r.failed ?? null), [null, 529, 'reset', 'hang', 'refused']);
  } finally { await api.close(); }
});

test('compatibility matrix fake API: the /goal evaluator answers from the condition, the continued turn gets the feedback', async () => {
  const api = await startFakeApi();
  try {
    const post = async (body: object) => (await fetch(`${api.url}/v1/messages`, { method: 'POST', body: JSON.stringify({ model: 'm', max_tokens: 128000, ...body }) })).json();
    const system = [{ type: 'text', text: 'You are a Claude agent.' }, { type: 'text', text: 'You are evaluating a stop-condition hook in Claude Code. Read the conversation transcript carefully.' }];
    const evaluate = async (condition: string) => (await post({ system, messages: [{ role: 'user', content: [{ type: 'text', text: `Based on the conversation transcript above, has the following stopping condition been satisfied?\n\nCondition: ${condition}\n\nARGUMENTS: {}` }] }] })).content[0].text;
    const plan = 'Two steps ccm:g ccm-goal:no-yes';
    assert.deepEqual(JSON.parse(await evaluate(plan)), { ok: false, reason: 'the transcript does not show the last step yet' });
    assert.equal(JSON.parse(await evaluate(plan)).ok, true);
    assert.equal(JSON.parse(await evaluate(plan)).ok, true, 'the last answer repeats');
    assert.equal(JSON.parse(await evaluate('Never ccm-goal:impossible')).impossible, true);
    const broken = await evaluate('Broken ccm-goal:bad');
    assert.throws(() => JSON.parse(broken), 'a failed check: not JSON');
    assert.equal(JSON.parse(await evaluate('No plan')).reason, 'insufficient evidence in transcript');
    // Without all three signs it stays what it was: a side request, a main-loop request.
    assert.equal((await post({ system, messages: [{ role: 'user', content: 'Write a title' }] })).content[0].text, 'Compatibility check');
    api.script('@goal', ({ count, answer }: { count: number; answer: () => string }) => count === 1 ? { text: 'not JSON' } : { text: answer() });
    assert.equal(await evaluate('Scripted ccm-goal:yes'), 'not JSON');
    assert.deepEqual(api.requests.filter((r: { kind: string }) => r.kind === 'goal').map((r: { condition: string; check: number }) => [r.condition.split(' ')[0], r.check]),
      [['Two', 1], ['Two', 2], ['Two', 3], ['Never', 1], ['Broken', 1], ['No', 1], ['Scripted', 1]]);
    const seen: unknown[] = [];
    api.script('g', ({ step, feedback, feedbacks }: { step: number; feedback?: string; feedbacks: number }) => { seen.push([step, feedback ?? null, feedbacks]); return { text: 'ok' }; });
    const tools = [{ name: 'Agent' }, { name: 'Bash' }];
    const set = [{ role: 'user', content: [{ type: 'text', text: '<command-args>Two ccm:g</command-args>' }, { type: 'text', text: 'A session-scoped Stop hook is now active with condition: "Two ccm:g".' }] }];
    const fed = [...set, { role: 'assistant', content: 'one' }, { role: 'user', content: '<system-reminder>\nStop hook feedback:\n[Two ccm:g]: step two is missing\n</system-reminder>' }];
    await post({ tools, messages: set });
    await post({ tools, messages: fed });
    assert.deepEqual(seen, [[0, null, 0], [0, 'step two is missing', 1]]);
  } finally { await api.close(); }
});

test('compatibility matrix fake API: a subagent\'s progress label request, a fork of its conversation or one of its own', async () => {
  const api = await startFakeApi();
  try {
    const ask = async (body: Record<string, unknown>) => (await fetch(`${api.url}/v1/messages`, { method: 'POST', body: JSON.stringify({ model: 'm', stream: true, ...body }) })).text();
    const fork = { tools: [{ name: 'Bash' }], messages: [{ role: 'user', content: 'Do the work ccm:helper' }, { role: 'assistant', content: 'On it.' },
      { role: 'user', content: 'Describe your most recent action in 3-5 words using present tense (-ing). Do not use tools.' }] };
    const own = { system: 'You write a 3-5 word progress label for a background agent, from short notes about what it is doing.',
      messages: [{ role: 'user', content: 'Do the work ccm:helper\nDescribe the agent\'s most recent action in 3-5 words using present tense (-ing).' }] };
    assert.match(await ask(fork), /Checking the work/);
    api.script('@progress', ({ name }: { name?: string }) => ({ text: `Label for ${name}` }));
    assert.match(await ask(fork), /Label for helper/);
    assert.match(await ask(own), /Label for helper/);
    assert.deepEqual(api.requests.map((r: { kind: string }) => r.kind), ['progress', 'progress', 'progress']);
  } finally { await api.close(); }
});
