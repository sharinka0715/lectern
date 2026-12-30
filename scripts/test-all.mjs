#!/usr/bin/env node
// One entry for the complete offline test suite, locally and in CI:
//   typecheck → unit tests (with the installed-CLI branch cases) → build → every
//   offline desktop e2e script, one after another.
//
//   npm run test:all                       everything
//   npm run test:all -- --e2e-only         reuse the current dist/, run only e2e
//   npm run test:all -- --only e2e,saved-history-ui-e2e
//   npm run test:all -- --from settings-e2e
//   npm run test:all -- --list
//   npm run test:all -- --shard 1/3        a third of the steps and of the unit tests, balanced by time (CI)
//
// Logs go to test-results/test-all/<step>.log, a summary to summary.txt/json.
// tmux is isolated: TMUX/TMUX_PANE are unset and TMUX_TMPDIR points at a fresh
// private directory per step. Each step closes its sockets before the suite
// removes its private directories.
// On Linux without a display the whole run is re-executed under xvfb-run.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, createWriteStream } from 'node:fs';
import { finished } from 'node:stream/promises';
import { stepOutput, unitReportProblem } from './test-output.mjs';
import { suiteOptions } from './test-options.mjs';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANNOTATIONS_PER_STEP, annotation, inGitHubActions, tailSummary } from './gh-annotations.mjs';
import { e2eScripts, needsClaude, e2eCommand } from './test-catalog.mjs';
import { nextStep, shardOf, skipReason, unitPart } from './test-all-plan.mjs';
import { offlineEnv } from './fixtures/offline-env.mjs';
import { createPrivateTmux, privateTmux } from './fixtures/private-tmux.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);

const args = process.argv.slice(2);
let options;
try { options = suiteOptions(args); }
catch (error) { console.error(error.message); process.exit(2); }
const { values, only, include, e2eList, retries, timeoutMinutes, jobs, shard } = options;
if (values.help) {
  console.log(`Usage: node scripts/test-all.mjs [options]
  --e2e-only           skip typecheck, unit tests and build (uses the current dist/)
  --skip-typecheck     skip the type check (CI runs it on Linux only: the same compiler
                       and sources everywhere, and Linux's case-sensitive paths are stricter)
  --skip-unit          skip the unit tests
  --skip-build         skip the build (typecheck still runs unless --e2e-only)
  --no-e2e             stop after the build
  --only a,b           run only these steps (typecheck, unit, build or e2e names)
  --from name          start the e2e list at this script
  --retries n          rerun a failing e2e up to n times (reported as flaky)
  --timeout-min n      per-step timeout in minutes (default 10, unit tests 20, 40 on macOS)
  --shard i/n          run only shard i of n: build in each, the unit tests cut by file time
                       into n parts (one in each), the other steps split by their usual time
                       (scripts/test-all-plan.mjs), the same every run
  --all-platforms      also run steps skipped on this platform (see scripts/test-all-plan.mjs;
                       --only implies it)
  --jobs n             run up to n steps at a time (default 1); e2e wait for the build
  --list               print the steps and exit`);
  process.exit(0);
}

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const steps = [
  { name: 'typecheck', command: [npx, 'tsc', '--noEmit'], skip: !include('typecheck') },
  // 40 minutes on macOS: its runner takes about 25 for them (the real Antigravity and Codex CLI tests), 9 on Linux.
  { name: 'unit', command: [npm, 'test'], env: { LECTERN_NATIVE_BRANCH_TEST: '1', LECTERN_UNIT_REPORT: '1' }, timeout: process.platform === 'darwin' ? 40 : 20, skip: !include('unit') },
  // Only the bundle (`npm run build` without its tsc): the typecheck step checks the types once,
  // also when shards build on several runners.
  { name: 'build', command: [npm, 'run', 'bundle'], skip: !include('build') },
  ...e2eList.map(name => ({ name, command: e2eCommand(name), e2e: true, retries })),
].filter(step => !step.skip && (!only || only.includes(step.name)));

// Steps that do not apply on this platform stay out unless named with --only (scripts/test-all-plan.mjs).
const notHere = only || values['all-platforms'] ? [] : steps.filter(step => skipReason(process.platform, step.name));
const applicable = steps.filter(step => !notHere.includes(step));
const unitFiles = readdirSync(path.join(root, 'tests')).filter(name => name.endsWith('.test.ts')).sort();
if (shard && shard.count > (applicable.some(step => step.name === 'unit') ? unitFiles.length : applicable.length)) {
  console.error('More shards than available work'); process.exit(2);
}
const planned = shard ? shardOf(applicable.map(step => step.name), shard.index, shard.count, jobs) : undefined;
const selected = planned ? applicable.filter(step => planned.steps.includes(step.name)) : applicable;
const shardLabel = shard ? `shard ${shard.index}/${shard.count}` : '';
// In shards, each runs its part of the unit tests, of about the same time (unitPart): `npm run test:files` with them.
const unitStep = selected.find(step => step.name === 'unit');
if (unitStep) {
  const part = shard ? unitPart(unitFiles, shard.index, shard.count) : unitFiles;
  if (!part.length) { console.error('No unit files in this shard'); process.exit(2); }
  const workers = Math.max(1, Math.min(4, availableParallelism() - 1));
  unitStep.files = part.map(name => `tests/${name}`);
  unitStep.command = [npm, 'run', '-s', 'test:files', '--', `--test-concurrency=${workers}`, ...unitStep.files];
  if (shard) unitStep.part = `${part.length} of ${unitFiles.length} files`;
}
selected.forEach((step, index) => { step.number = index + 1; });

if (!selected.length) { console.error('No steps selected'); process.exit(2); }
if (values.list) {
  for (const step of selected) console.log(step.part ? `${step.name} (${step.part})` : step.name);
  for (const step of notHere) console.error(`(not on ${process.platform}: ${step.name}, ${skipReason(process.platform, step.name)})`);
  if (planned) console.error(`(${shardLabel}: about ${Math.round(planned.seconds)} s on the ${process.platform} CI runner)`);
  process.exit(0);
}

// Re-execute under a virtual display on headless Linux.
if (selected.some(step => step.e2e || step.name === 'unit') && process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY && !process.env.LECTERN_TEST_ALL_XVFB) {
  if (spawnSync('sh', ['-c', 'command -v xvfb-run'], { stdio: 'ignore' }).status !== 0) {
    console.error('No DISPLAY and xvfb-run is missing. Install xvfb (apt-get install xvfb) or set DISPLAY.');
    process.exit(2);
  }
  const child = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1600x1000x24', process.execPath, fileURLToPath(import.meta.url), ...args],
    { stdio: 'inherit', env: { ...process.env, LECTERN_TEST_ALL_XVFB: '1' } });
  process.exit(child.status ?? 1);
}

const results = path.join(root, 'test-results');
const logs = path.join(results, 'test-all');
rmSync(logs, { recursive: true, force: true });
mkdirSync(logs, { recursive: true });

// Parent for the tmux directories inherited by the steps.
const tmuxRoot = mkdtempSync(path.join(process.platform === 'win32' ? tmpdir() : '/tmp', 'lectern-test-all-'));
const baseEnv = offlineEnv(process.env, tmuxRoot);

// Each attempt gets its own directory, so steps that
// run at the same time (--jobs) never share a tmux server.
function killPrivateTmux() {
  if (process.platform !== 'win32' && existsSync(tmuxRoot)) {
    for (const step of readdirSync(tmuxRoot)) privateTmux(path.join(tmuxRoot, step), { env: baseEnv }).killAll();
  }
  rmSync(tmuxRoot, { recursive: true, force: true });
}

const running = new Set();
let cancelled = false;
function stopChild(child, signal = 'SIGTERM') {
  if (!child?.pid) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
    else process.kill(-child.pid, signal);
  } catch { /* already gone */ }
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (cancelled) return;
    cancelled = true;
    for (const child of running) stopChild(child);
    setTimeout(() => { for (const child of running) stopChild(child, 'SIGKILL'); }, 2000).unref();
  });
}

function runStep(step, attempt) {
  const log = path.join(logs, attempt ? `${step.name}.retry${attempt}.log` : `${step.name}.log`);
  const started = Date.now();
  const limit = (values['timeout-min'] === undefined ? step.timeout ?? timeoutMinutes : timeoutMinutes) * 60_000;
  const directory = path.join(tmuxRoot, `${step.number}-${attempt}`);
  const home = path.join(directory, 'home');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const tmux = createPrivateTmux(directory, { env: { ...offlineEnv(process.env, home), ...step.env } });
  return new Promise((resolve, reject) => {
    const out = createWriteStream(log);
    out.write(`$ ${step.command.join(' ')}\n`);
    const child = spawn(step.command[0], step.command.slice(1), {
      cwd: root, env: tmux.env, stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32', shell: process.platform === 'win32',
    });
    running.add(child);
    let tail = '', logError;
    // Never race step cleanup against a child still using this private HOME.
    // On a broken log, drain its pipes and wait for close before reporting failure.
    const flushed = finished(out, { cleanup: true }).catch(error => {
      logError = error;
      if (running.has(child)) {
        stopChild(child, 'SIGKILL');
        child.stdout.resume();
        child.stderr.resume();
      }
    });
    const output = stepOutput(step.e2e ? step.name : undefined);
    const keep = (chunk, stream = 'runner') => {
      if (!out.destroyed && !out.write(chunk) && stream !== 'runner') {
        const source = stream === 'out' ? child.stdout : child.stderr;
        source.pause();
        out.once('drain', () => source.resume());
      }
      tail = (tail + output.write(stream, chunk)).slice(-20000);
    };
    child.stdout.on('data', chunk => keep(chunk, 'out'));
    child.stderr.on('data', chunk => keep(chunk, 'err'));
    let timedOut = false;
    let force;
    const timer = setTimeout(() => {
      timedOut = true;
      keep(`\n[test-all] timed out after ${limit / 60_000} min\n`);
      stopChild(child);
      // The leader may exit while a helper keeps its pipes open. Its process
      // group remains ours until close, including during the grace period.
      force = setTimeout(() => { if (running.has(child)) stopChild(child, 'SIGKILL'); }, 5000);
    }, limit);
    child.on('error', error => keep(`\n[test-all] ${error.message}\n`));
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      clearTimeout(force);
      running.delete(child);
      // A test may leave helpers (tmux clients, Electron helpers) in its group.
      if (process.platform !== 'win32') { try { if (child.pid) process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }
      const seconds = (Date.now() - started) / 1000;
      if (!out.destroyed) out.end(`\n[test-all] exit ${code ?? signal} after ${seconds.toFixed(1)} s\n`);
      flushed.then(() => {
        tmux.killAll();
        // A retry must never see its predecessor's profile. The outer pass
        // still handles attempts interrupted before they reached this point.
        rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
        const problem = logError ? `\n[test-all] Cannot write log: ${logError.message}` : '';
        const report = output.finish();
        if (step.files && !timedOut && !logError) {
          try {
            const actual = JSON.parse(readFileSync(path.join(logs, 'unit-files.json'), 'utf8'));
            if (code === 0) report.notRun = unitReportProblem(step.files, actual);
            report.omitted = actual.flatMap(row => (row.omitted ?? []).map(test => ({ file: row.file, ...test })));
          } catch {
            if (code === 0) report.notRun = 'Missing or unreadable unit-files.json';
          }
        }
        if (report.notRun) report.annotations.unshift(annotation('error', { title: `${step.name} not run` }, report.notRun));
        resolve({ ok: code === 0 && !timedOut && !logError && !report.notRun, code, signal, seconds, timedOut,
          tail: tail + problem, log, logFailed: !!logError, ...report });
      }).catch(reject);
    });
  });
}

const claudeAvailable = spawnSync(process.platform === 'win32' ? 'where' : 'sh', process.platform === 'win32' ? ['claude'] : ['-c', 'command -v claude'], { env: baseEnv, stdio: 'ignore' }).status === 0;
const summary = [];
// GitHub annotations per failed step (see emitAnnotations) and for steps that passed only on retry.
const failureAnnotations = new Map();
const retryWarnings = [];
const began = Date.now();
console.log(`test-all: ${selected.length} steps${shard ? ` (${shardLabel}, about ${(planned.seconds / 60).toFixed(1)} min on the ${process.platform} CI runner)` : ''}${jobs > 1 ? `, ${jobs} at a time` : ''}, logs in ${path.relative(root, logs)}/ (tmux in ${tmuxRoot})`);
for (const reason of new Set(notHere.map(step => skipReason(process.platform, step.name)))) {
  console.log(`Not on ${process.platform} (${reason}): ${notHere.filter(step => skipReason(process.platform, step.name) === reason).map(step => step.name).join(', ')}`);
}
/** One step with its retries; records the result and returns whether it passed. */
async function runOne(step) {
  if (needsClaude.has(step.name) && !claudeAvailable) {
    console.log(`✖ ${step.name}  needs Claude Code on PATH (npm install -g @anthropic-ai/claude-code)`);
    summary.push({ number: step.number, name: step.name, ok: false, blocked: true, seconds: 0, note: 'claude not installed' });
    failureAnnotations.set(step.name, [annotation('error', { title: `${step.name} not run` }, 'Claude Code is not on PATH')]);
    return false;
  }
  if (jobs > 1) console.log(`… ${step.name}`); else process.stdout.write(`… ${step.name}\r`);
  let result = await runStep(step, 0);
  const first = result;
  const attempts = [first];
  while (!cancelled && !result.ok && !result.logFailed && !result.notRun && step.e2e && attempts.length <= (step.retries ?? 0)) {
    console.log(`↻ ${step.name} failed (exit ${result.code ?? result.signal}), retry ${attempts.length}`);
    result = await runStep(step, attempts.length);
    attempts.push(result);
  }
  const flaky = result.ok && attempts.length > 1;
  const seconds = attempts.reduce((total, attempt) => total + attempt.seconds, 0);
  if (!result.ok) failureAnnotations.set(step.name, result.annotations.length ? result.annotations
    : [annotation('error', { title: `${step.name} failed${result.timedOut ? ' (timed out)' : ` (exit ${result.code ?? result.signal})`}` }, tailSummary(result.tail))]);
  if (flaky) retryWarnings.push(annotation('warning', { title: `${step.name} passed only on retry` }, tailSummary(first.tail)));
  const note = result.notRun ?? (step.name === 'unit' ? result.unit : result.notes.join(' '));
  summary.push({ number: step.number, name: step.name, ok: result.ok, flaky, seconds: Math.round(seconds), note,
    ...(result.notRun && { blocked: true }), ...(step.files && { files: step.files }),
    ...(result.omitted?.length && { omitted: result.omitted }),
    log: path.relative(root, result.log), timedOut: result.timedOut, ...(result.logFailed && { logFailed: true }),
    attempts: attempts.map(({ code, signal, seconds, timedOut, log }) => ({ code, signal, seconds, timedOut, log: path.relative(root, log) })) });
  console.log(`${result.ok ? (flaky ? '⚠' : '✔') : '✖'} ${step.name}  ${seconds.toFixed(1)} s${flaky ? '  (passed on retry)' : ''}${note ? `  ${note}` : ''}`);
  if (!result.ok) console.log(result.tail.split('\n').slice(-25).map(line => `    ${line}`).join('\n'));
  return result.ok;
}

// Up to --jobs steps at a time, taken in list order: an e2e starts once the build has passed
// (without it nothing after it can run meaningfully) and steps in `oneAtATime` never overlap one
// another. With more than one job, the steps in `runsAlone` (scripts/test-all-plan.mjs) wait until
// the others are done and then run one after another. With one job: one after another, in order.
const pending = [...selected];
const active = new Map();
let build = selected.some(step => step.name === 'build') ? 'pending' : 'passed';
try {
  while (pending.length || active.size) {
    if (cancelled) break;
    const step = nextStep(pending, [...active.values()], jobs, build);
    if (step) {
      pending.splice(pending.indexOf(step), 1);
      const run = runOne(step).then(ok => { if (step.name === 'build') build = ok ? 'passed' : 'failed'; active.delete(run); });
      active.set(run, step);
    } else if (active.size) await Promise.race(active.keys());
    else if (build === 'failed' && pending.every(item => item.e2e)) {
      for (const blocked of pending) summary.push({
        number: blocked.number, name: blocked.name, ok: false, blocked: true, seconds: 0, note: 'blocked by failed build',
      });
      break;
    } else throw Error('No eligible step while work remains');
  }
} finally {
  // Other steps can still be closing if one step's cleanup threw.
  await Promise.allSettled(active.keys());
  killPrivateTmux();
}
if (cancelled) process.exit(130);
if (summary.length !== selected.length) throw Error('Incomplete test plan');
summary.sort((a, b) => a.number - b.number);
const failed = summary.filter(s => !s.ok);
const flaky = summary.filter(s => s.flaky);
const minutes = ((Date.now() - began) / 60_000).toFixed(1);
const lines = [
  `test-all ${failed.length ? 'FAILED' : 'PASSED'} in ${minutes} min on ${process.platform}-${process.arch}, node ${process.version}${shard ? `, ${shardLabel}` : ''}`,
  ...summary.map(s => `${s.ok ? (s.flaky ? 'FLAKY' : 'PASS ') : s.blocked ? 'BLOCK' : 'FAIL '} ${s.name.padEnd(28)} ${String(s.seconds).padStart(5)} s${s.note ? `  ${s.note}` : ''}`),
  `${summary.length - failed.length}/${summary.length} passed${flaky.length ? `, ${flaky.length} only on retry` : ''}${failed.length ? `; failed: ${failed.map(s => s.name).join(', ')}` : ''}`,
];
writeFileSync(path.join(logs, 'summary.txt'), lines.join('\n') + '\n');
writeFileSync(path.join(logs, 'summary.json'), JSON.stringify({ ok: !failed.length, minutes: Number(minutes), platform: process.platform, ...(shard && { shard: shardLabel }), steps: summary }, null, 2));
console.log('\n' + lines.join('\n'));
if (inGitHubActions) emitAnnotations();
if (process.env.GITHUB_STEP_SUMMARY && existsSync(path.dirname(process.env.GITHUB_STEP_SUMMARY))) {
  const table = ['| Step | Result | Seconds | Note |', '| --- | --- | ---: | --- |',
    ...summary.map(s => `| ${s.name} | ${s.ok ? (s.flaky ? '⚠ flaky' : '✅') : '❌'} | ${s.seconds} | ${s.note ?? ''} |`)];
  const omitted = summary.flatMap(step => step.omitted ?? []);
  if (omitted.length) {
    table.push('', '#### Skipped and pending unit tests', '');
    for (const { file, name, kind, reason } of omitted.slice(0, 25)) {
      const label = [kind, file, name, reason].filter(Boolean).join(' — ').replace(/[`\r\n]/g, ' ').slice(0, 500);
      table.push('- `' + label + '`');
    }
    if (omitted.length > 25) table.push('- See `unit-files.json` for the complete list.');
  }
  writeFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${lines[0]}\n\n${table.join('\n')}\n`, { flag: 'a' });
}
process.exit(failed.length ? 1 : 0);

/** GitHub keeps about 10 error annotations per step: the first annotation of every
 * failed step comes first, then the remaining ones in step order, then one naming
 * whatever did not fit. Steps that needed a retry get a warning with the first failure. */
function emitAnnotations() {
  const lists = selected.filter(step => failureAnnotations.has(step.name)).map(step => failureAnnotations.get(step.name));
  const ordered = [...lists.map(list => list[0]), ...lists.flatMap(list => list.slice(1))];
  const shown = ordered.length > ANNOTATIONS_PER_STEP + 1 ? ordered.slice(0, ANNOTATIONS_PER_STEP) : ordered;
  for (const line of shown) console.log(line);
  if (shown.length < ordered.length) {
    console.log(annotation('error', { title: `${ordered.length - shown.length} more failures` }, `Failed steps: ${failed.map(s => s.name).join(', ')}`));
  }
  for (const line of retryWarnings) console.log(line);
}
