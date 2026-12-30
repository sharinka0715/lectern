import { parseArgs } from 'node:util';
import { e2eScripts } from './test-catalog.mjs';

export function suiteOptions(args) {
  const flags = ['skip-typecheck', 'skip-unit', 'skip-build', 'no-e2e', 'e2e-only', 'all-platforms', 'list'];
  const fields = ['only', 'from', 'retries', 'timeout-min', 'jobs', 'shard'];
  const { values, tokens } = parseArgs({ args, tokens: true, options: Object.fromEntries([
    ...flags.map(name => [name, { type: 'boolean' }]),
    ...fields.map(name => [name, { type: 'string' }]),
    ['help', { type: 'boolean', short: 'h' }],
  ]) });
  const seen = new Set();
  for (const token of tokens) if (token.kind === 'option') {
    if (seen.has(token.name)) throw Error(`Repeated --${token.name}`);
    seen.add(token.name);
  }
  const only = values.only?.split(',').map(s => s.trim());
  if (only && new Set(only).size !== only.length) throw Error('Repeated --only step');
  for (const name of only ?? []) {
    if (!['typecheck', 'unit', 'build', ...e2eScripts].includes(name)) throw Error(`Unknown step "${name}"`);
  }
  const first = values.from === undefined ? 0 : e2eScripts.indexOf(values.from);
  if (first < 0) throw Error(`Unknown e2e script "${values.from}"`);
  const e2eList = values['no-e2e'] ? [] : e2eScripts.slice(first);
  const include = name => e2eList.includes(name) || (!e2eScripts.includes(name) && !values['e2e-only'] && !values[`skip-${name}`]);
  if (only?.some(name => !include(name)) || (values['no-e2e'] && values.from)) throw Error('Conflicting step filters');
  const jobs = Number(values.jobs ?? 1), retries = Number(values.retries ?? 0), timeoutMinutes = Number(values['timeout-min'] ?? 10);
  if (!Number.isSafeInteger(jobs) || jobs < 1) throw Error('--jobs takes a positive integer');
  if (!Number.isSafeInteger(retries) || retries < 0 || values.retries?.trim() === '') throw Error('--retries takes a nonnegative integer');
  if (!(timeoutMinutes > 0 && timeoutMinutes * 60000 <= 2147483647)) throw Error('Invalid --timeout-min');
  let shard;
  if (values.shard !== undefined) {
    const match = /^(\d+)\/(\d+)$/.exec(values.shard);
    const index = Number(match?.[1]), count = Number(match?.[2]);
    if (!(index >= 1 && index <= count && Number.isSafeInteger(count))) throw Error('--shard takes i/n with 1 <= i <= n');
    shard = { index, count };
  }
  return { values, only, include, e2eList, jobs, retries, timeoutMinutes, shard };
}
