// Where Claude Code and Antigravity CLI compact on their own (src/shared/compact-threshold.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { agyCompactOverride, agyCompactThreshold, agyModelCompactThreshold, claudeCompactThreshold } from '../src/shared/compact-threshold';

test('Claude Code compacts 33,000 tokens short of its auto-compact window (67,000 with 100,000, measured)', () => {
  assert.deepEqual(claudeCompactThreshold(100000, 'window'), { tokens: 67000, source: 'window' });
  assert.deepEqual(claudeCompactThreshold(1000000, 'estimate'), { tokens: 967000, source: 'estimate' });
  assert.equal(claudeCompactThreshold(33000, 'window'), undefined);
});

test('Antigravity CLI: 512,000 for Gemini 4 Neon and Carbon, 256,000 for every other model (measured, 1.5.29)', () => {
  for (const model of ['gemini-4-neon', 'Gemini 4 Neon (High)', 'gemini-4-carbon', 'Gemini 4 Carbon (Medium)']) assert.equal(agyModelCompactThreshold(model), 512000, model);
  for (const model of ['gemini-4-hydrogen', 'Gemini 4 Argon (Medium)', 'gemini-3.1-pro', 'Gemini 3.8 Flash (Medium)', 'claude-opus-5-5',
    'Claude Sonnet 5.5 (Low)', 'gpt-oss-120b-maas', 'gemini-pro-orchestrator-argon', 'Orchestrator (Neon)', 'my-custom-model', ''])
    assert.equal(agyModelCompactThreshold(model), 256000, model);
});

test('AGY_CLI_AUTO_COMPACT_OVERRIDE is read as agy reads it, and what agy ignores is no override', () => {
  // Seen in agy's /context: 300K, 80% and 12.5% of a 1M window, 50k, 0.25M, 1000.
  const read = (value: string) => agyCompactOverride(value, 1000000);
  assert.deepEqual(['300K', '80%', '12.5%', '50k', '0.25M', '1000', ' 700000 '].map(read), [300000, 800000, 125000, 50000, 250000, 1000, 700000]);
  // Ignored by agy (its default instead): not a count, 0, over the window or 100%.
  assert.deepEqual(['abc', '2M', '0', '150%', '', '5 K', '-1'].map(read), [undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
  // A share needs the window.
  assert.equal(agyCompactOverride('80%'), undefined);
  assert.deepEqual(agyCompactThreshold('Gemini 4 Neon (High)', 1000000, '300K'), { tokens: 300000, source: 'override', override: '300K' });
  assert.deepEqual(agyCompactThreshold('Gemini 4 Neon (High)', 1000000, 'abc'), { tokens: 512000, source: 'model' });
  assert.deepEqual(agyCompactThreshold('my-custom-model', 1000000), { tokens: 256000, source: 'model' });
});
