// The workflow plans from a checkout with Node only, before npm ci.
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { resolveVersions } from './versions.mjs';
import { SCENARIOS } from './scenarios.mjs';
import { splitScenarios } from './shards.mjs';

/** Validate before building the app, opening a display, or looking up a release. */
export function matrixOptions(args, env = process.env) {
  const fields = ['versions', 'scenarios', 'shard', 'version-timeout', 'output', 'executable'];
  const flags = ['build', 'installed', 'keep', 'keep-failed'];
  const { values, tokens } = parseArgs({ args, tokens: true, options: Object.fromEntries([
    ...fields.map(name => [name, { type: 'string' }]),
    ...flags.map(name => [name, { type: 'boolean' }]),
  ]) });
  const seen = new Set();
  for (const { kind, name } of tokens) if (kind === 'option') {
    if (seen.has(name)) throw Error(`Repeated --${name}`);
    if (typeof values[name] === 'string' && !values[name].trim()) throw Error(`Empty --${name}`);
    seen.add(name);
  }
  if (values.installed && (values.versions || env.CC_MATRIX_VERSIONS || env.CC_MATRIX_CATALOG))
    throw Error('--installed cannot be combined with a release list');
  const timeout = values['version-timeout'] ?? env.CC_MATRIX_VERSION_TIMEOUT;
  if (timeout !== undefined && !(Number(timeout) > 0 && Number.isFinite(Number(timeout) * 1000)))
    throw Error('Invalid --version-timeout');
  return values;
}

export function selectScenarios(text = '') {
  const wanted = text.split(/[\s,]+/).filter(Boolean);
  if (!wanted.length) return SCENARIOS;
  if (new Set(wanted).size !== wanted.length) throw Error('Repeated scenario id');
  const selected = SCENARIOS.filter(s => wanted.includes(s.id));
  const unknown = wanted.filter(id => !selected.some(s => s.id === id));
  if (unknown.length) throw Error(`Unknown scenario: ${unknown.join(', ')}. Known: ${SCENARIOS.map(s => s.id).join(', ')}`);
  return selected;
}

/** A subset might live entirely in one of the usual halves. Schedule it
 * as 1/1 in that case. The report job checks the exact expected rows. */
export function matrixJobs(text) {
  return splitScenarios(selectScenarios(text))
    .filter(part => part.scenarios.length)
    .map(part => Object.fromEntries(part.scenarios.map(s => [s.id, s.features])));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const plan = matrixJobs(process.env.CC_MATRIX_SCENARIOS);
  const { versions, distTags } = await resolveVersions();
  console.log('matrix=' + JSON.stringify(versions));
  console.log('catalog=' + JSON.stringify({ versions, distTags }));
  console.log('plan=' + JSON.stringify(plan));
  console.log('shards=' + JSON.stringify(plan.map((_, i) => i + 1)));
  console.log('count=' + plan.length);
}
