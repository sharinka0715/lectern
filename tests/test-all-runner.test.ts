import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

// Execute the real scheduler with tiny synthetic scripts. Never touch the parent suite's
// reports, node_modules, display, user profile, or tmux. A build failure is intentional.
test('runner reports retries, isolated homes, timeouts and blocked tests from actual child processes', {
  timeout: 40_000,
}, t => {
  const root = mkdtempSync(path.join(tmpdir(), 'lt-plan-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = (...parts: string[]) => path.join(root, ...parts);
  mkdirSync(file('scripts', 'fixtures'), { recursive: true });
  mkdirSync(file('tests'));
  for (const script of ['test-all', 'gh-annotations', 'test-catalog', 'test-options', 'test-output',
    'test-all-plan', 'test-reporter-annotations', 'fixtures/private-tmux', 'fixtures/offline-env']) {
    copyFileSync(new URL(`../scripts/${script}.mjs`, import.meta.url), file('scripts', script + '.mjs'));
  }
  writeFileSync(file('scripts', 'unit-file-seconds.json'), '{"linux":{}}');
  const run = (code: number, ...args: string[]) => {
    const result = spawnSync(process.execPath, ['scripts/test-all.mjs', ...args], {
      cwd: root, encoding: 'utf8', timeout: 10_000,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DISPLAY: ':fixture', HOME: root,
        GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: file('actions.md'),
        ANTHROPIC_API_KEY: 'must-be-dropped', CODEX_HOME: 'must-be-dropped' },
    });
    assert.ifError(result.error);
    assert.equal(result.status, code, result.stderr + result.stdout);
    return result.stdout;
  };
  const summary = () => JSON.parse(readFileSync(file('test-results', 'test-all', 'summary.json'), 'utf8'));
  const testCommand = 'node --test --test-reporter=spec --test-reporter-destination=stdout ' +
    '--test-reporter=./scripts/test-reporter-annotations.mjs --test-reporter-destination=stdout';
  writeFileSync(file('package.json'), JSON.stringify({ scripts: { 'test:files': testCommand } }));
  const unit = (name: string) => file('tests', name + '.test.ts');
  writeFileSync(unit('ok'), "require('node:test')('runs', () => {})");
  writeFileSync(unit('skipped'), "require('node:test')('平台 | optional', { skip: 'macOS only' }, () => {})");
  run(0, '--only', 'unit');
  const expected = ['tests/ok.test.ts', 'tests/skipped.test.ts'];
  assert.deepEqual(summary().steps[0].files, expected);
  const records = JSON.parse(readFileSync(file('test-results', 'test-all', 'unit-files.json'), 'utf8'));
  assert.deepEqual(records.map((row: { file: string }) => row.file).sort(), expected);
  const skippedFile = records.find((row: { file: string }) => row.file === expected[1]);
  assert.equal(skippedFile.skipped, 1);
  assert.deepEqual(skippedFile.omitted, [{ name: '平台 | optional', kind: 'skip', reason: 'macOS only' }]);
  assert.deepEqual(summary().steps[0].omitted, [{ file: expected[1], ...skippedFile.omitted[0] }]);
  assert.match(readFileSync(file('actions.md'), 'utf8'), /skipped\.test\.ts.*平台.*macOS only/);
  writeFileSync(unit('ok'), "require('node:test').todo('pending')");
  run(1, '--only', 'unit');
  assert.match(summary().steps[0].note, /No unit tests ran/);
  writeFileSync(unit('ok'), "require('node:test')('runs', () => {})");
  // Node counts a file without tests as a pass. A successful process on its
  // own does not prove that all files in this shard registered tests.
  writeFileSync(unit('empty'), '// no tests');
  run(1, '--only', 'unit');
  const empty = summary().steps[0];
  assert.equal(empty.ok, false);
  assert.equal(empty.attempts[0].code, 0);
  assert.match(empty.note, /empty\.test\.ts/);
  writeFileSync(file('scripts', 'e2e.mjs'), `
    import { appendFileSync, existsSync, readFileSync } from 'node:fs';
    if (process.env.ANTHROPIC_API_KEY || process.env.CODEX_HOME) throw Error('contaminated home');
    const retry = existsSync('homes');
    if (retry && existsSync(readFileSync('homes', 'utf8').trim())) throw Error('first profile still present');
    appendFileSync('homes', process.env.HOME + '\\n');
    if (!retry) process.exit(9);
    process.stdout.write('NOTE: recovered');
  `);

  const retried = run(0, '--only', 'e2e', '--retries', '1');
  const [step] = summary().steps;
  assert.match(retried, /::warning.*passed only on retry/);
  assert.ok(step.flaky && step.ok);
  assert.equal(step.note, 'recovered');
  assert.deepEqual(step.attempts.map((attempt: { code: number }) => attempt.code), [9, 0]);
  for (const attempt of step.attempts) assert.match(readFileSync(file(attempt.log), 'utf8'), /\[test-all\] exit /);
  const homes = readFileSync(file('homes'), 'utf8').trim().split('\n');
  assert.equal(new Set(homes).size, 2);
  assert.ok(homes.every(home => !existsSync(home)), 'every attempt removed its private home');

  writeFileSync(file('package.json'), JSON.stringify({ scripts: { bundle: 'node fail.cjs' } }));
  writeFileSync(file('fail.cjs'), 'process.exit(12)');
  run(1, '--only', 'build,e2e', '--jobs', '2');
  const [build, blocked] = summary().steps;
  assert.equal(build.ok, false);
  assert.equal(blocked.blocked, true);
  assert.equal(existsSync(file('test-results', 'test-all', 'e2e.log')), false);

  writeFileSync(file('scripts', 'e2e.mjs'), "process.stdout.write('SKIP e2e: missing CLI')");
  const unavailable = run(1, '--only', 'e2e', '--retries', '1');
  assert.match(unavailable, /::error.*not run.*missing CLI/);
  const skipped = summary().steps[0];
  assert.equal(skipped.ok, false);
  assert.equal(skipped.blocked, true);
  assert.equal(skipped.note, 'SKIP e2e: missing CLI');
  assert.equal(skipped.attempts.length, 1, 'rerunning cannot install a missing CLI');

  writeFileSync(file('scripts', 'e2e.mjs'), 'setInterval(() => {}, 1000);');
  const timeout = run(1, '--only', 'e2e', '--timeout-min', '0.005');
  assert.match(timeout, /::error.*timed out/);
  assert.equal(summary().steps[0].timedOut, true);
  assert.match(readFileSync(file('test-results', 'test-all', 'e2e.log'), 'utf8'), /timed out/);

  // Fail opening the next step's log with EISDIR. The hanging e2e still gets reaped
  // before the scheduler finishes, without treating a broken log as a flaky test.
  writeFileSync(file('fail.cjs'), "require('node:fs').mkdirSync('test-results/test-all/e2e.log')");
  const failedLog = run(1, '--only', 'build,e2e', '--retries', '1');
  assert.match(failedLog, /Cannot write log/);
  const failed = summary().steps[1];
  assert.equal(failed.logFailed, true);
  assert.equal(failed.timedOut, false);
  assert.equal(failed.attempts.length, 1);
});
