// How CI shards the suite (scripts/test-all-plan.mjs): the unit tests cut by file time into one part per shard, the
// other steps each in one shard, build in every one; and the unit part's command runs as `npm test` does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
// @ts-expect-error: a plain .mjs module without types
import { shardOf, unitPart } from '../scripts/test-all-plan.mjs';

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
  const steps = ['typecheck', 'unit', 'build', 'e2e', 'agent-tabs-e2e', 'agy-ui-e2e', 'quit-dialog-e2e', 'pet-ui-e2e', 'new-step-e2e'];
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
