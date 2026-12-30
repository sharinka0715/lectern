// npm run test:cc-matrix -- [--versions 2.1.329,stable] [--scenarios new-chat,tools] [--keep | --keep-failed]
//                           [--installed] (use only claude on PATH, no registry or installation)
//                           [--shard 1/2] [--build] [--output dir] [--executable packaged-app]
// Drives the desktop app against real Claude Code releases in tmux, each in a
// sandbox with a loopback fake Anthropic API: no model requests, no access to the
// user's own Claude configuration or tmux server. Writes report.json and report.md
// (feature × version) under test-results/cc-matrix/ (or --output). `--shard i/2` runs
// only that half of the scenarios (shards.mjs; CI runs both halves side by side and
// `report.mjs merge` puts them together).
// Environment: CC_MATRIX_VERSIONS, CC_MATRIX_SCENARIOS, CC_MATRIX_SHARD, CC_MATRIX_CACHE
// (where releases are installed), CC_MATRIX_KEEP=1, CC_MATRIX_VERSION_TIMEOUT (seconds per
// release, default 36 minutes, 24 for a shard; also --version-timeout).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { offlineEnv } from '../fixtures/offline-env.mjs';
import { ensureVersion } from './install.mjs';
import { DIST_TAGS, resolveVersions } from './versions.mjs';
import { startFakeApi } from './fake-api.mjs';
import { createSandbox, descendants, reap } from './sandbox.mjs';
import { launchApp, ui, writeWorkspaces, observeNativeNudges } from './app.mjs';
import { matrixOptions, selectScenarios } from './plan.mjs';
import { FEATURES, prepareFolders } from './scenarios.mjs';
import { parseShard, shardScenarios } from './shards.mjs';
import { recordScenario, runFailed, writeReport } from './report.mjs';
import { errorSummary, failureAnnotations, inGitHubActions, meaningfulLines } from '../gh-annotations.mjs';

const options = matrixOptions(process.argv.slice(2));
const selected = selectScenarios(options.scenarios ?? process.env.CC_MATRIX_SCENARIOS);
const shard = parseShard(options.shard ?? process.env.CC_MATRIX_SHARD);
const planned = shardScenarios(selected, shard);
const scenarios = planned.scenarios;
if (!scenarios.length) throw Error('No scenarios selected for this shard');

// Electron needs a display; on a headless Linux box run under xvfb-run.
if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.CC_MATRIX_NO_XVFB) {
  const result = spawnSync('xvfb-run', ['-a', '-s', '-screen 0 1600x1000x24', process.execPath, ...process.argv.slice(1)], { stdio: 'inherit', env: { ...process.env, CC_MATRIX_NO_XVFB: '1' } });
  process.exit(result.status ?? 1);
}

const keep = options.keep || process.env.CC_MATRIX_KEEP === '1';
const sharded = shard && shard.count > 1;
// Each release gets a bounded run; scenarios past the budget are reported, not run. The slowest
// releases took up to 31.5 minutes on a GitHub runner with every scenario (2.1.321, 2026-12-10):
// 36 leaves room. Half of that run is 14.8-16.6 minutes (shards.mjs): 24 leaves room within the job's 35.
const budgetMs = Number(options['version-timeout'] ?? process.env.CC_MATRIX_VERSION_TIMEOUT ?? (sharded ? 24 : 36) * 60) * 1000;
const executable = options.executable;
const output = path.resolve(options.output ?? path.join('test-results', 'cc-matrix'));
const log = (...parts) => console.log(`[cc-matrix ${new Date().toISOString().slice(11, 19)}]`, ...parts);

if (!executable && (options.build || !existsSync('dist/main/index.cjs'))) {
  log('building the app');
  execFileSync('npm', ['run', 'build'], { stdio: 'inherit' });
}
async function installedClaude() {
  const home = await mkdtemp(path.join(tmpdir(), 'lectern-version-'));
  try {
    const env = { ...offlineEnv(process.env, home), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
    const call = (command, args) => execFileSync(command, args, { env, encoding: 'utf8', timeout: 15000 }).trim();
    const binary = await realpath(call('sh', ['-c', 'command -v claude']));
    const version = call(binary, ['--version']).match(/^(\d+\.\d+\.\d+)\b/)?.[1];
    if (!version) throw Error('Cannot determine the installed Claude Code release');
    return { versions: [version], distTags: {}, binary };
  } finally { await rm(home, { recursive: true, force: true }); }
}
const { versions, distTags, binary: installed } = options.installed
  ? await installedClaude() : await resolveVersions({ list: options.versions });
log(`versions: ${versions.join(', ')}; ${sharded ? `shard ${shard.index}/${shard.count} (about ${Math.round(planned.seconds / 60)} min on a GitHub runner), ` : ''}scenarios: ${scenarios.map(s => s.id).join(', ') || 'none'}`);
const appVersion = JSON.parse(await readFile('package.json', 'utf8')).version;
const report = { generatedAt: new Date().toISOString(), platform: `${process.platform}-${process.arch}`, appVersion, distTags,
  features: Object.fromEntries(FEATURES.map(feature => [feature.id, feature.title])), runs: [] };
let failed = 0;
// GitHub annotations for CI, most telling first: failed scenarios, aborted runs, then isolation and cleanup.
const annotations = [];
// A cancellation ends the scenario wait; the normal finally block owns cleanup.
let stopped = false, stop;
const cancellation = new Promise(resolve => { stop = resolve; });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  if (stopped) return;
  stopped = true;
  log(`${signal}: cleaning up`);
  stop();
});

function matrixPhase(sandbox) {
  let open = true;
  // A timed-out or cancelled scenario may still hold these helpers during cleanup.
  const whileOpen = (read, fallback) => (...args) => open && sandbox.hasTmuxDirectory() ? read(...args) : fallback;
  return {
    sandbox: { ...sandbox, tmux: whileOpen(sandbox.tmux, ''), panes: whileOpen(sandbox.panes, []), capture: whileOpen(sandbox.capture, '') },
    stopTmuxAccess: () => { open = false; },
  };
}

for (const version of versions) {
  if (stopped) break;
  const started = Date.now();
  const dir = path.join(output, version);
  await mkdir(dir, { recursive: true });
  const run = { version, tags: DIST_TAGS.filter(tag => distTags[tag] === version), ...(sharded && { shard }), features: {}, scenarios: {}, notes: {} };
  for (const scenario of scenarios) for (const feature of scenario.features) run.features[feature] = { status: 'not-covered' };
  const nudges = new Set();
  let api, watcher, watchError, watching = false;
  const phases = new Map();
  try {
    const binary = installed ?? await ensureVersion(version, { log });
    api = await startFakeApi({ logFile: path.join(dir, 'fake-api.jsonl') });
    watching = true;
    // Each phase has its own app, account state and tmux environment.
    watcher = (async () => {
      while (watching) {
        for (const { sandbox } of phases.values()) observeNativeNudges(sandbox, nudges);
        await new Promise(resolve => setTimeout(resolve, 400));
      }
    })().catch(error => { watchError = error; });
    for (const scenario of scenarios) {
      if (stopped) break;
      if (watchError) throw watchError;
      const t0 = Date.now();
      if (t0 - started > budgetMs) {
        for (const feature of scenario.features) run.features[feature] = { status: 'fail', error: `not run: the ${budgetMs / 60000} min budget for this release was used up` };
        continue;
      }
      log(`${version} · ${scenario.id}`);
      const phase = scenario.sandboxPhase ?? 'main';
      if (!phases.has(phase)) {
        const sandbox = await createSandbox({ version, binary, api, label: version + '-' + phase });
        const state = matrixPhase(sandbox);
        phases.set(phase, state);
        state.folders = await prepareFolders(sandbox, phase);
        await writeWorkspaces(sandbox, Object.values(state.folders));
        state.launched = await launchApp(sandbox, { output: phase === 'main' ? dir : path.join(dir, phase), executable });
        state.child = state.launched.app.process();
      }
      if (stopped) break;
      const { sandbox, launched, folders } = phases.get(phase);
      const helpers = ui(launched.page, sandbox);
      const results = {};
      const ctx = {
        version, api, sandbox, folders, page: launched.page, app: launched.app, ui: helpers, dir,
        note: (key, value) => { run.notes[`${scenario.id}.${key}`] = JSON.parse(JSON.stringify(value ?? null).replaceAll(sandbox.root, '<sandbox>')); },
        /** One feature row: pass unless fn throws; `skip(reason)` marks it n/a. */
        async check(feature, fn) {
          if (!scenario.features.includes(feature)) throw new Error(`${scenario.id} does not declare ${feature}`);
          try {
            const outcome = await fn();
            // Multiple assertions can contribute to one feature (e.g. a
            // background launch and its result). Never erase an earlier failure.
            if (results[feature]?.status !== 'fail')
              results[feature] = outcome?.skip ? { status: 'skip', reason: outcome.skip } : { status: 'pass' };
          } catch (error) {
            results[feature] = { status: 'fail', error: String(error?.stack ?? error).slice(0, 2000) };
            throw error;
          }
        },
      };
      let error;
      let timeout;
      try {
        await Promise.race([scenario.run(ctx), cancellation,
          new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error(`scenario timed out after ${scenario.timeoutMs / 1000}s`)), scenario.timeoutMs); })]);
      } catch (caught) { error = caught || Error('scenario rejected without an error'); }
      finally { clearTimeout(timeout); }
      if (stopped) break;
      if (error) {
        const pane = await helpers.pane().catch(() => undefined);
        const evidence = { error: String(error?.stack ?? error), screen: sandbox.capture(pane).split('\n'), transcript: await helpers.transcript().catch(() => []), tools: await helpers.tools().catch(() => []),
          requests: api.requests.slice(-12) };
        await writeFile(path.join(dir, `${scenario.id}.failure.json`), JSON.stringify(evidence, null, 2));
        await launched.page.screenshot({ path: path.join(dir, `${scenario.id}.failure.png`) }).catch(() => {});
        log(`${version} · ${scenario.id} FAILED: ${String(error?.message ?? error).split('\n')[0]}`);
        const screen = meaningfulLines(evidence.screen.join('\n'), Infinity).slice(-6).map(line => `| ${line}`);
        annotations.push({ title: `claude-code ${version} · ${scenario.id}: ${scenario.features.filter(f => results[f]?.status !== 'pass').join(', ')}`,
          message: [errorSummary(error), ...(screen.length ? ['screen (last lines):', ...screen] : [])].join('\n') });
      }
      recordScenario(run, scenario, results, Date.now() - t0, error);
      await helpers.closeChat().catch(() => {});
      await launched.page.keyboard.press('Escape').catch(() => {});
    }
    watching = false;
    await watcher;
    if (watchError) throw watchError;
  } catch (error) {
    run.error = String(error?.stack ?? error);
    log(`${version} aborted: ${error?.message ?? error}`);
    annotations.push({ title: `claude-code ${version} aborted`, message: errorSummary(error) });
    for (const [id, item] of Object.entries(run.features)) if (item.status === 'not-covered') run.features[id] = { status: 'fail', error: `run aborted: ${error?.message ?? error}` };
  } finally {
    watching = false;
    for (const phase of phases.values()) phase.stopTmuxAccess();
    await watcher;
    const appTrees = [];
    run.rendererErrors = [];
    for (const { launched, child } of phases.values()) {
      if (child?.pid && child.exitCode === null && child.signalCode === null) appTrees.push(...descendants(child.pid));
      if (launched) run.rendererErrors.push(...launched.errors.slice(0, 20));
      await launched?.app.close().catch(() => {});
    }
    if (api) {
      const ssh = (await Promise.all([...phases.values()].map(({ sandbox }) => sandbox.blockedSsh()))).flat()
        .map(args => `ssh:${args.split(/\s+/).find(arg => /@|^[a-z0-9.-]+\.[a-z]+$/i.test(arg)) ?? args.slice(0, 40)}`);
      const hosts = [...new Set([...api.external.map(entry => entry.host), ...ssh])];
      run.api = { requests: api.requests.length, kinds: api.requests.reduce((acc, r) => ({ ...acc, [r.kind]: (acc[r.kind] ?? 0) + 1 }), {}), unknown: api.unknown, externalHosts: hosts };
      // Every outside connection was refused; one aimed at the Anthropic API means
      // the sandbox let a real model request through, which fails the run.
      if (hosts.some(host => /(^|\.)anthropic\.com(:\d+)?$/.test(host))) {
        run.features.isolation = { status: 'fail', error: `attempted connections to ${hosts.join(', ')}` };
      } else run.features.isolation = { status: 'pass' };
      await api.close();
    }
    run.nudges = [...nudges];
    const anyFailed = runFailed(run);
    // Stop any remaining app workers before their tmux directories can disappear.
    const appLeftovers = await reap(appTrees);
    const leftovers = [
      ...appLeftovers,
      ...(await Promise.all([...phases.values()].map(({ sandbox }) => sandbox.close({ keep: keep || anyFailed && process.env.CI !== 'true' && options['keep-failed'] })))).flat(),
    ];
    // A process that outlives the run (a Claude, a shell, the app) is a bug in what was tested.
    run.leftovers = leftovers;
    run.features.cleanup = leftovers.length ? { status: 'fail', error: `still running after the run: ${leftovers.map(item => `${item.pid} ${item.command}`).join('; ')}` } : { status: 'pass' };
    for (const id of ['isolation', 'cleanup']) {
      if (run.features[id]?.status === 'fail') annotations.push({ title: `claude-code ${version} · ${id}`, message: String(run.features[id].error ?? '').slice(0, 1200) });
    }
    const unrun = Object.entries(run.features).filter(([, item]) => item.status === 'fail' && /^not run: /.test(item.error ?? '')).map(([id]) => id);
    if (unrun.length) annotations.push({ title: `claude-code ${version}: ${unrun.length} features not run (time budget)`, message: unrun.join(', ') });
    run.durationMs = Date.now() - started;
    if (runFailed(run)) failed++;
    report.runs.push(run);
    await writeFile(path.join(dir, 'run.json'), JSON.stringify(run, null, 2));
    await writeReport(output, report, FEATURES);
    log(`${version} done in ${Math.round(run.durationMs / 1000)}s: ${Object.entries(run.features).map(([id, item]) => `${id}=${item.status}`).join(' ')}`);
  }
}
log(`report: ${path.join(output, 'report.md')}`);
if (inGitHubActions) for (const line of failureAnnotations(annotations, { what: 'matrix failures' })) console.log(line);
process.exit(stopped ? 130 : failed ? 1 : 0);
