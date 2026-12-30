// Coverage report for the Claude Code compatibility matrix: JSON for machines,
// Markdown (feature × version) for people. `node scripts/cc-matrix/report.mjs
// merge <out-dir> [--versions '["2.1.332",…]' --shards 2] <report.json...>` combines the
// CI reports (one per release and shard) into one, and exits 1 when anything failed or an
// expected release or shard reported nothing.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { compareVersions } from './versions.mjs';
import { SHARD_COUNT } from './shards.mjs';

const MARK = { pass: '✅ pass', fail: '❌ fail', skip: '➖ n/a', 'not-covered': '⬜ not covered' };
const RANK = { 'not-covered': 0, skip: 1, pass: 2, fail: 3 };
const union = lists => [...new Set(lists.flat())];

/** One release's shard runs as one run: each feature as the shard that ran it reported it (the
 * worse result when both did, as for isolation and cleanup), counts added up, the slower shard's
 * time as the duration. A shard of `count` that reported nothing is an error of the release. */
export function mergeShards(reports, expected, plan) {
  const version = reports[0].version;
  const count = expected ?? (reports.some(p => p.shard?.count === SHARD_COUNT) ? SHARD_COUNT : 1);
  if (![1, SHARD_COUNT].includes(count)) throw Error(`Invalid shard count ${count}`);
  const errors = [], byIndex = new Map(), scenarios = new Set();
  for (const part of reports) {
    const shard = part.shard ?? { index: 1, count: 1 };
    const { index } = shard;
    if (shard.count !== count || !Number.isInteger(index) || index < 1 || index > count) {
      errors.push(`unexpected shard ${index}/${shard.count}, expected ${count}`);
      continue;
    }
    if (byIndex.has(index)) {
      errors.push(`duplicate shard ${index}/${count}`);
      continue;
    }
    byIndex.set(index, part);
    if (plan) {
      const tasks = plan[index - 1];
      const check = (kind, keys, results) => {
        const missing = new Set(keys);
        for (const id of Object.keys(results ?? {})) {
          if (!missing.delete(id)) errors.push(`shard ${index}/${count} unexpected ${kind}: ${id}`);
        }
        if (missing.size) errors.push(`shard ${index}/${count} missing ${kind}: ${[...missing].join(', ')}`);
      };
      check('scenario', Object.keys(tasks), part.scenarios);
      check('feature', [...Object.values(tasks).flat(), 'isolation', 'cleanup'], part.features);
      for (const id of ['isolation', 'cleanup']) {
        if (part.features?.[id]?.status !== 'pass') errors.push(`shard ${index}/${count} did not pass ${id}`);
      }
    }
    for (const id of Object.keys(part.scenarios ?? {})) {
      if (scenarios.has(id)) errors.push(`scenario reported twice: ${id}`);
      scenarios.add(id);
    }
  }
  const parts = [...byIndex.values()].sort((a, b) => (a.shard?.index ?? 1) - (b.shard?.index ?? 1));
  if (count === 1 && parts.length === 1 && !errors.length) return parts[0];
  const features = {};
  for (const part of parts) for (const [id, item] of Object.entries(part.features ?? {})) {
    const known = features[id];
    if (known && id !== 'isolation' && id !== 'cleanup') errors.push(`feature reported twice: ${id}`);
    if (item.status !== 'fail' && !completed(item)) errors.push(`feature not checked: ${id}`);
    if (known?.status === 'fail' && item.status === 'fail') features[id] = { status: 'fail', error: `${known.error ?? ''}\n${item.error ?? ''}`.trim() };
    else if (!known || RANK[item.status] > RANK[known.status]) features[id] = item;
  }
  const missing = Array.from({ length: count }, (_, i) => i + 1).filter(index => !parts.some(part => (part.shard?.index ?? 1) === index));
  // The first line of each shard's own error (the stack stays in that shard's report).
  errors.push(...parts.filter(part => part.error).map(part => `${part.shard ? `shard ${part.shard.index}/${part.shard.count}: ` : ''}${String(part.error).split('\n')[0]}`),
    ...missing.map(index => `shard ${index}/${count} reported nothing (its job failed before the report or was cancelled)`));
  const apis = parts.map(part => part.api).filter(Boolean);
  return {
    version, tags: union(parts.map(part => part.tags ?? [])),
    shards: parts.map(part => ({ ...part.shard, durationMs: part.durationMs })),
    features, scenarios: Object.assign({}, ...parts.map(part => part.scenarios)), notes: Object.assign({}, ...parts.map(part => part.notes)),
    ...(errors.length && { error: errors.join('\n') }),
    ...(apis.length && { api: {
      requests: apis.reduce((sum, api) => sum + (api.requests ?? 0), 0),
      kinds: apis.reduce((acc, api) => { for (const [kind, n] of Object.entries(api.kinds ?? {})) acc[kind] = (acc[kind] ?? 0) + n; return acc; }, {}),
      unknown: apis.flatMap(api => api.unknown ?? []), externalHosts: union(apis.map(api => api.externalHosts ?? [])),
    } }),
    nudges: union(parts.map(part => part.nudges ?? [])), leftovers: parts.flatMap(part => part.leftovers ?? []),
    rendererErrors: parts.flatMap(part => part.rendererErrors ?? []),
    durationMs: Math.max(0, ...parts.map(part => part.durationMs ?? 0)),
  };
}

/** Runs merged per release; `versions` expected with `shards` shards each are errors when missing. */
export function mergeRuns(runs, { versions = [], plan, shards = plan?.length } = {}) {
  if (plan !== undefined && (!Array.isArray(plan) || ![1, SHARD_COUNT].includes(plan.length) ||
      shards !== plan.length || plan.some(part => !part || !Object.keys(part).length)))
    throw Error('Invalid scenario plan');
  const byVersion = new Map(versions.map(version => [version, []]));
  for (const run of runs) {
    if (!byVersion.has(run.version)) byVersion.set(run.version, []);
    byVersion.get(run.version).push(run);
  }
  return [...byVersion].map(([version, parts]) => {
    if (!parts.length) return { version, features: {}, scenarios: {}, durationMs: 0,
      error: `no report from any of its ${shards ?? 1} shard${(shards ?? 1) === 1 ? '' : 's'}` };
    const result = mergeShards(parts, shards, plan);
    if (versions.length && !versions.includes(version))
      return { ...result, error: [`unexpected version ${version}`, result.error].filter(Boolean).join('\n') };
    return result;
  });
}

const completed = item => item?.status === 'pass' || item?.status === 'skip';

/** A scenario may return without reaching a check, or fail after all checks.
 * A supported skip is always an explicit result of check(). */
export function recordScenario(run, scenario, results, ms, error) {
  const reason = error && String(error.message ?? error).split('\n')[0];
  const missing = [];
  for (const feature of scenario.features) {
    if (!Object.hasOwn(results, feature)) missing.push(feature);
    run.features[feature] = results[feature] ?? {
      status: 'fail', error: reason ? `not reached: ${reason}` : 'declared check did not run',
    };
  }
  const problem = reason || (missing.length && `missing checks: ${missing.join(', ')}`);
  const ok = !error && scenario.features.every(feature => completed(run.features[feature]));
  run.scenarios[scenario.id] = { ms, ok, ...(problem && { error: problem }) };
}
const scenarioFailures = run => Object.entries(run.scenarios ?? {}).filter(([, item]) => !item.ok);

/** A scenario can fail after its final feature assertion. */
export const runFailed = run => Boolean(run.error) || scenarioFailures(run).length > 0
  || Object.values(run.features ?? {}).some(item => !completed(item));
export function renderMarkdown(report, features) {
  const runs = [...report.runs].sort((a, b) => compareVersions(a.version, b.version));
  const titles = new Map(features?.map(feature => [feature.id, feature.title]));
  const featureIds = [...new Set([...titles.keys(), ...runs.flatMap(run => Object.keys(run.features))])];
  const title = id => titles.get(id) ?? report.features?.[id] ?? id;
  const lines = [`# Claude Code compatibility matrix`, '', `Generated ${report.generatedAt} on ${report.platform}, Lectern ${report.appVersion}.`, ''];
  lines.push(`| Feature | ${runs.map(run => run.version + (run.tags?.length ? ` (${run.tags.join(', ')})` : '')).join(' | ')} |`);
  lines.push(`| --- | ${runs.map(() => '---').join(' | ')} |`);
  for (const id of featureIds) lines.push(`| ${title(id)} | ${runs.map(run => MARK[run.features[id]?.status ?? 'not-covered']).join(' | ')} |`);
  lines.push('', '| Version | Result | Duration | Requests | Blocked external hosts | Native one-time prompts seen (the app handles them) |', '| --- | --- | --- | --- | --- | --- |');
  for (const run of runs) {
    const counts = Object.values(run.features).reduce((acc, item) => ({ ...acc, [item.status]: (acc[item.status] ?? 0) + 1 }), {});
    const result = [run.error && 'error', counts.fail && `${counts.fail} failed`].filter(Boolean).join(', ') || (runFailed(run) ? 'error' : 'ok');
    const shards = run.shards?.length > 1 ? ` (${run.shards.map(shard => `${shard.index}/${shard.count} ${Math.round((shard.durationMs ?? 0) / 1000)} s`).join(', ')})` : '';
    lines.push(`| ${run.version} | ${result} (${counts.pass ?? 0} pass) | ${Math.round(run.durationMs / 1000)} s${shards} | ${run.api?.requests ?? 0} | ${(run.api?.externalHosts ?? []).join(', ') || '—'} | ${(run.nudges ?? []).join(', ') || '—'} |`);
  }
  const failures = runs.flatMap(run => Object.entries(run.features).filter(([, item]) => item.status === 'fail').map(([id, item]) => ({ version: run.version, id, item })));
  const errors = runs.filter(run => run.error);
  const scenarios = runs.flatMap(run => scenarioFailures(run).map(([id, item]) => ({ version: run.version, id, item })));
  if (failures.length || errors.length || scenarios.length) {
    lines.push('', '## Failures', '');
    for (const run of errors) lines.push(`- **${run.version}**: ${String(run.error).split('\n').filter(line => line.trim() && !/^\s+at /.test(line)).slice(0, 4).map(line => line.slice(0, 400)).join('; ')}`);
    for (const { version, id, item } of scenarios)
      lines.push(`- **${version} · ${id}**: ${String(item.error ?? 'scenario failed').split('\n')[0]}`);
    for (const { version, id, item } of failures) lines.push(`- **${version} · ${title(id)}**: ${String(item.error ?? '').split('\n')[0].slice(0, 400)}`);
  }
  const notes = runs.flatMap(run => Object.entries(run.features).filter(([, item]) => item.status === 'skip' && item.reason).map(([id, item]) => `- ${run.version} · ${title(id)}: ${item.reason}`));
  if (notes.length) lines.push('', '## Not applicable', '', ...notes);
  // Observations worth comparing across releases.
  const shown = { 'onboarding.screens': 'First-run screens answered', 'new-chat.models': 'Model list', 'permission.bash-options': 'Bash permission options' };
  const observed = runs.flatMap(run => Object.entries(shown).filter(([key]) => run.notes?.[key]).map(([key, label]) => `- ${run.version} · ${label}: ${JSON.stringify(run.notes[key])}`));
  if (observed.length) lines.push('', '## Observed', '', ...observed);
  lines.push('', '| Version | Scenario durations (s) |', '| --- | --- |');
  for (const run of runs) lines.push(`| ${run.version} | ${Object.entries(run.scenarios ?? {}).map(([id, item]) => `${id} ${Math.round(item.ms / 1000)}${item.ok ? '' : '✗'}`).join(', ')} |`);
  return lines.join('\n') + '\n';
}

export async function writeReport(dir, report, features) {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
  await writeFile(path.join(dir, 'report.md'), renderMarkdown(report, features));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2] === 'merge') {
  const [, , , out, ...rest] = process.argv;
  const files = [], expect = {};
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--versions') expect.versions = JSON.parse(rest[++i]);
    else if (rest[i] === '--plan') expect.plan = JSON.parse(rest[++i]);
    else if (rest[i] === '--shards') expect.shards = Number(rest[++i]);
    else files.push(rest[i]);
  }
  // A report merged before (a re-run's earlier cc-matrix-report artifact) is not counted again.
  const reports = (await Promise.all(files.map(async file => JSON.parse(await readFile(file, 'utf8'))))).filter(report => !report.merged);
  if (!reports.length && !expect.versions?.length) { console.error('no reports to merge'); process.exit(2); }
  const merged = { platform: 'unknown', appVersion: 'unknown', ...reports[0], merged: true, generatedAt: new Date().toISOString(),
    runs: mergeRuns(reports.flatMap(report => report.runs), expect),
    features: Object.assign({}, ...reports.map(report => report.features)) };
  const features = Object.entries(merged.features).map(([id, title]) => ({ id, title }));
  await writeReport(out, merged, features.length ? features : undefined);
  console.log(renderMarkdown(merged, features.length ? features : undefined));
  const failed = merged.runs.filter(runFailed).map(run => run.version);
  if (failed.length) { console.error(`compatibility matrix failed for ${failed.join(', ')}`); process.exit(1); }
}
