// How CI shards the suite (scripts/test-all-plan.mjs): the unit tests cut by file time into one part per shard, the
// other steps each in one shard, build in every one; and the unit part's command runs as `npm test` does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
// @ts-expect-error: a plain .mjs module without types
import { nextStep, oneAtATime, platformSeconds, runsAlone, shardOf, stepSeconds, unitPart } from '../scripts/test-all-plan.mjs';

// @ts-expect-error: plain .mjs modules without declarations
import { e2eScripts, needsClaude, usesTsx } from '../scripts/test-catalog.mjs';
// @ts-expect-error: plain .mjs modules without declarations
import { offlineEnv } from '../scripts/fixtures/offline-env.mjs';
// @ts-expect-error: plain .mjs modules without declarations
import { suiteOptions } from '../scripts/test-options.mjs';
// @ts-expect-error: plain .mjs module without declarations
import { stepOutput, unitFilesReporter, unitReportProblem } from '../scripts/test-output.mjs';

const steps: string[] = ['typecheck', 'unit', 'build', ...e2eScripts];
const files = readdirSync(new URL('./', import.meta.url)).filter(name => name.endsWith('.test.ts')).sort();
const seconds = JSON.parse(readFileSync(new URL('../scripts/unit-file-seconds.json', import.meta.url), 'utf8')) as Record<string, Record<string, number>>;

test('the unit tests cut into parts: each file in exactly one, in order, the same every time, about even in time', () => {
  for (const platform of ['linux', 'darwin']) for (const count of [1, 2, 3, 4]) {
    const parts: string[][] = Array.from({ length: count }, (_, index) => unitPart(files, index + 1, count, platform));
    assert.deepEqual(parts.flat().sort(), files, `${platform} ${count}: every file once`);
    for (const part of parts) assert.deepEqual(part, [...part].sort(), 'files keep their order');
    assert.deepEqual(unitPart(files, 1, count, platform), parts[0], 'the same split every time');
    const time = (part: string[]) => part.reduce((sum, file) => sum + (seconds[platform][file] ?? 0.5), 0);
    const longest = Math.max(...files.map(file => seconds[platform][file] ?? 0.5));
    const times = parts.map(time);
    assert.ok(Math.max(...times) - Math.min(...times) <= longest, `${platform} ${count}: ${times.map(Math.round).join(' / ')} s`);
  }
});

test('each shard has build and its part of the unit tests; every other step is in exactly one shard', () => {
  for (const platform of ['linux', 'darwin']) for (const count of [1, 2, 3, 4]) {
    const shards: { steps: string[]; seconds: number }[] = Array.from({ length: count }, (_, index) => shardOf(steps, index + 1, count, 2, undefined, platform));
    for (const shard of shards) for (const name of ['unit', 'build']) assert.ok(shard.steps.includes(name), `${platform} ${count}: ${name} in each`);
    for (const name of steps.filter(name => name !== 'unit' && name !== 'build'))
      assert.equal(shards.filter(shard => shard.steps.includes(name)).length, 1, `${platform} ${count}: ${name} once`);
    for (const shard of shards) assert.deepEqual(shard.steps, steps.filter(name => shard.steps.includes(name)), 'steps keep their order');
  }
});

test('npm run test:files is npm test without its file list', () => {
  const scripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts as Record<string, string>;
  assert.equal(scripts.test, `${scripts['test:files']} tests/*.test.ts`);
});

test('offline plan covers every desktop entry once and cannot run native account probes', () => {
  const scripts = readdirSync(new URL('../scripts/', import.meta.url))
    .filter(file => file === 'native-mode-matrix.mjs' || (/(?:e2e|-ui)\.mjs$/.test(file) && file !== 'native-e2e.mjs'))
    .map(file => file.slice(0, -4));
  assert.deepEqual([...e2eScripts].sort(), scripts.sort());
  assert.equal(new Set(steps).size, steps.length);
  for (const step of [...oneAtATime, ...runsAlone, ...needsClaude, ...usesTsx]) assert.ok(steps.includes(step), step);
  for (const table of [stepSeconds, ...Object.values(platformSeconds)]) {
    for (const [name, time] of Object.entries(table as Record<string, number>))
      assert.ok(steps.includes(name) && time > 0, name);
  }
  for (const table of Object.values(seconds)) for (const [file, time] of Object.entries(table))
    assert.ok(files.includes(file) && time > 0, file);
  const nested = readdirSync(new URL('./', import.meta.url), { recursive: true, encoding: 'utf8' });
  assert.deepEqual(nested.filter(file => file.endsWith('.test.ts')).sort(), files, 'no unit file hidden outside the glob');
});

test('CLI rejects invalid selections before running anything, including a missing value and a contradictory filter', () => {
  for (const args of [['--only'], ['--only', ''], ['--only', ',unit'], ['--only', 'unit,unit'], ['--only', 'native-e2e'],
    ['--only', 'typo'], ['--only', 'build', '--skip-build'], ['--only', 'unit', '--e2e-only'], ['--only', 'e2e', '--no-e2e'],
    ['--jobs', 'NaN'], ['--jobs', '0.1'], ['--shard', '2/1'], ['--shard', '0/2'], ['--shard', '1/2', '--shard', '2/2'],
    ['--from', 'unknown'], ['--from', 'accounts-e2e', '--only', 'e2e'], ['--retries', 'Infinity'], ['--timeout-min', '-1'],
    ['--skip-tsc']]) assert.throws(() => suiteOptions(args), args.join(' '));
  assert.deepEqual(suiteOptions(['--only', 'build, e2e', '--jobs', '2']).only, ['build', 'e2e']);
  const { shard, include, e2eList } = suiteOptions(['--shard', '3/4', '--from', 'side-panel-e2e', '--skip-typecheck']);
  assert.deepEqual(shard, { index: 3, count: 4 });
  assert.equal(e2eList[0], 'side-panel-e2e');
  assert.ok(!include('typecheck') && include('unit') && include('build'));
});

test('test environments keep tools and display but never inherit a host account, endpoint, agent or native opt-in', () => {
  const parent = { PATH: 'tools', DISPLAY: ':32', HOME: 'old', CLAUDE_CONFIG_DIR: 'old', CODEX_HOME: 'old', GEMINI_CLI_HOME: 'old',
    ANTHROPIC_API_KEY: 'old', OPENAI_API_KEY: 'old', AGY_LLM_GATEWAY_URL: 'old', GITHUB_TOKEN: 'old', HTTPS_PROXY: 'old',
    BASH_ENV: 'old', XDG_CONFIG_HOME: 'old', NODE_OPTIONS: 'old', TMUX: 'old', TMUX_TMPDIR: 'old', SSH_AUTH_SOCK: 'old',
    LECTERN_NATIVE_BRANCH_TEST: 'old', LECTERN_E2E_EXECUTABLE: 'old', LECTERN_DEV_URL: 'old', FILE_INDEX_MEASURE_ONLY: 'old' };
  const env = offlineEnv(parent, '/isolated');
  assert.equal(env.HOME, '/isolated');
  assert.equal(env.DISPLAY, parent.DISPLAY);
  assert.equal(env.PATH, parent.PATH);
  assert.ok(!Object.values(env).includes('old'));
  assert.equal(parent.HOME, 'old');
});

test('parallel steps obey the build, exclusive and clipboard barriers, even when build fails', () => {
  const unit = { name: 'unit' }, build = { name: 'build' }, check = { name: 'typecheck' };
  const desktop = (name: string) => ({ name, e2e: true });
  const copy = desktop('bang-command-e2e'), paste = desktop('composer-chips-e2e');
  const light = desktop('sidebar-split-e2e'), alone = desktop('file-index-e2e');
  const pick = (pending: { name: string }[], busy: { name: string }[], state = 'passed') => nextStep(pending, busy, 2, state);
  assert.equal(pick([light, build, unit], [], 'pending'), build);
  assert.equal(pick([light, unit], [build], 'pending'), undefined);
  assert.equal(pick([light, unit, check], [], 'failed'), check);
  assert.equal(pick([light, unit], [], 'failed'), unit);
  assert.equal(pick([light], [], 'failed'), undefined);
  assert.equal(pick([paste, light], [copy]), light);
  assert.equal(pick([copy], [paste]), undefined);
  const synthetic = desktop('manual-ui-e2e');
  assert.equal(pick([paste, synthetic], [copy]), synthetic, 'a DOM-only paste has no shared clipboard');
  assert.equal(pick([paste, light], [synthetic]), paste);
  assert.equal(pick([desktop('flowchart-ui-e2e')], [paste]), undefined, 'copy button uses the clipboard');
  assert.equal(pick([copy], [alone]), undefined);
  assert.equal(pick([alone], [light]), undefined);
  assert.equal(pick([unit, alone, light], []), light);
  assert.equal(pick([alone, unit], []), alone);
  assert.equal(pick([light], [check, copy]), undefined);
  assert.equal(nextStep([unit, check, build], [], 1, 'pending'), unit);
});

test('summary survives UTF-8 and line splits, mixed streams, noisy failures and an unterminated final line', () => {
  const step = stepOutput();
  const notes = 'NOTE: 前台可用\r\nNOTE: 前台可用\n';
  step.write('err', '::er');
  for (const byte of Buffer.from(notes + 'ℹ tests 17\nℹ pass 12\nℹ fail 1\nℹ skipped 2\nℹ todo 1\nℹ cancelled 1\n'))
    step.write('out', Buffer.from([byte]));
  step.write('out', 'an assertion failed with payload ' + 'x'.repeat(100_000));
  step.write('err', 'ror title=test::navigation failed');
  assert.deepEqual(step.finish(), {
    notes: ['前台可用'],
    annotations: ['::error title=test::navigation failed'],
    unit: '17 tests: 12 passed, 1 failed, 2 skipped, 1 cancelled, 1 todo',
  });
  const available = stepOutput('codex-ui-e2e');
  available.write('out', 'SKIP other-e2e: optional\nSKIP codex-ui-e2e option: harmless');
  assert.equal(available.finish().notRun, undefined);
  const unavailable = stepOutput('codex-ui-e2e');
  unavailable.write('err', 'SKIP codex-');
  unavailable.write('err', 'ui-e2e: missing CLI\r\n');
  assert.equal(unavailable.finish().notRun, 'SKIP codex-ui-e2e: missing CLI');
  const interrupted = stepOutput();
  interrupted.write('out', 'ℹ tests 2');
  assert.equal(interrupted.finish().unit, '2 tests: ? passed, ? failed, ? skipped');
});

test('unit coverage checks the planned files and ignores file-level success without tests', () => {
  const files = ['tests/one.test.ts', 'tests/two.test.ts'];
  const legacy = unitFilesReporter();
  const record = (file: string, name: string, skip = false) =>
    legacy.observe({ type: 'test:pass', data: { name, file, skip } });
  record(files[0], 'test');
  record(files[0], 'test 2');
  record(files[1], files[1]);
  assert.match(unitReportProblem(files, legacy.files()), /two\.test\.ts/);
  record(files[1], 'platform skip', true);
  assert.equal(unitReportProblem(files, legacy.files()), undefined);
  const [one, two] = legacy.files();
  assert.equal(one.tests, 2);
  assert.equal(two.skipped, 1);
  assert.deepEqual(two.omitted, [{ name: 'platform skip', kind: 'skip' }]);
  assert.match(unitReportProblem([files[1]], [two]), /No unit tests ran/);
  const modern = unitFilesReporter();
  modern.observe({ type: 'test:pass', data: { name: 'pending', file: files[1], todo: 'not yet' } });
  modern.observe({ type: 'test:summary', data: { file: files[1],
    counts: { tests: 1, passed: 0, skipped: 0, failed: 0, todo: 1, cancelled: 0 }, duration_ms: 12 } });
  assert.deepEqual(modern.files()[0].omitted, [{ name: 'pending', kind: 'todo', reason: 'not yet' }]);
  assert.match(unitReportProblem(files, [one, one]), /repeated/);
  assert.match(unitReportProblem(files, [one, { ...two, tests: 0 }]), /No tests/);
  assert.match(unitReportProblem(files, [one, { ...two, cancelled: 1 }]), /cancelled/);
  assert.match(unitReportProblem(files, [one, { ...two, file: 'different.test.ts' }]), /Unexpected/);
  assert.match(unitReportProblem(files, null), /Invalid/);
  for (const malformed of [{ passed: 0 }, { skipped: -1, passed: 3 }, { failed: undefined }, { todo: '0' }]) {
    assert.match(unitReportProblem(files, [{ ...one, ...malformed }, two]), /Inconsistent/);
  }
  assert.equal(unitReportProblem(files, [{ ...one, passed: 1, todo: 1 }, two]), undefined);
});
