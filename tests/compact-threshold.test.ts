// Where Claude Code and Antigravity CLI compact on their own (src/shared/compact-threshold.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  agyCompactOverride,
  agyCompactThreshold,
  agyModelCompactThreshold,
  agyObservedCompactThreshold,
  agyReportsCompactShare,
  autoCompactEffectPreview,
  autoCompactThresholdProblem,
  autoCompactThresholdsOf,
  claudeAutoCompactEnv,
  claudeCompactThreshold,
  parseAgyAutoCompact,
  parseClaudeAutoCompact,
  parseCodexAutoCompact,
} from '../src/shared/compact-threshold';
import { defaultSessionOptions, loadDesktopState } from '../src/renderer/desktop-state';

test('Claude Code compacts 33,000 tokens short of its auto-compact window (67,000 with 100,000, measured)', () => {
  assert.deepEqual(claudeCompactThreshold(100000, 'window'), { tokens: 67000, source: 'window' });
  assert.deepEqual(claudeCompactThreshold(1000000, 'estimate'), { tokens: 967000, source: 'estimate' });
  assert.equal(claudeCompactThreshold(33000, 'window'), undefined);
});

test('Antigravity CLI fallback table matches agy 1.6.0 measured model thresholds', () => {
  for (const model of ['claude-opus-5-5', 'claude-opus-5-5-high', 'Claude Opus 5.5 (High)', 'claude-sonnet-5-5-low', 'Claude Sonnet 5.5 (Low)'])
    assert.equal(agyModelCompactThreshold(model), 840000, model);
  for (const model of [
    'gemini-4-neon', 'gemini-4-neon-xhigh', 'Gemini 4 Neon (High)', 'Gemini Neon (XHigh)',
    'gemini-4-carbon', 'Gemini 4 Carbon (Medium)', 'Gemini Carbon (High)',
    'gemini-pro-orchestrator-neon', 'gemini-pro-orchestrator', 'Orchestrator (Neon)', 'Orchestrator (Carbon)',
  ]) assert.equal(agyModelCompactThreshold(model), 512000, model);
  for (const model of [
    'gemini-helium', 'gemini-helium-xhigh', 'Gemini Helium (XHigh)',
    'gemini-4-hydrogen', 'Gemini Hydrogen (High)', 'Gemini 4 Argon (Medium)',
    'gemini-3.1-pro', 'Gemini 3.8 Flash (Medium)', 'gpt-oss-120b-maas',
    'gemini-pro-orchestrator-argon', 'Orchestrator (Argon)', 'my-custom-model', '',
  ]) assert.equal(agyModelCompactThreshold(model), 256000, model);
});

test('Antigravity CLI >= 1.5.30 derives exact threshold dynamically and handles 0%, 100%-clamped, and legacy versions', () => {
  assert.equal(agyReportsCompactShare('1.5.29'), false);
  assert.equal(agyReportsCompactShare('1.5.30'), true);
  assert.equal(agyReportsCompactShare('1.6.0'), true);
  assert.equal(agyReportsCompactShare(undefined), false);

  // Exact unrounded float64 samples from agy 1.5.30 & 1.6.0.
  assert.equal(agyObservedCompactThreshold({ version: '1.6.0', inputTokens: 175923, usedPercentage: 34.3599609375 }, 1048576), 512000);
  assert.equal(agyObservedCompactThreshold({ version: '1.6.0', inputTokens: 13005, usedPercentage: 1.5482142857142858 }, 1000000), 840000);
  // Future/unknown model with a novel threshold (768,000) is detected automatically without hardcoding.
  assert.deepEqual(
    agyCompactThreshold('Gemini Krypton (XHigh)', 1048576, undefined, { version: '1.6.0', inputTokens: 20000, usedPercentage: 20000 * 100 / 768000 }),
    { tokens: 768000, source: 'model' },
  );
  // 0% new chat and 100%-clamped samples fall back to cachedTokens instead of dividing by 0 or 100.
  assert.equal(agyObservedCompactThreshold({ version: '1.6.0', inputTokens: 0, usedPercentage: 0 }, 1048576), undefined);
  assert.equal(agyObservedCompactThreshold({ version: '1.6.0', inputTokens: 780000, usedPercentage: 100 }, 1048576), undefined);
  assert.deepEqual(
    agyCompactThreshold('Gemini Krypton (XHigh)', 1048576, undefined, { version: '1.6.0', inputTokens: 780000, usedPercentage: 100, cachedTokens: 768000 }),
    { tokens: 768000, source: 'model' },
  );
  // Legacy agy <= 1.5.29 reports percentage of context_window_size, never compact threshold.
  assert.equal(agyObservedCompactThreshold({ version: '1.5.26', inputTokens: 14295, usedPercentage: 1.3632774353027344 }, 1048576), undefined);
  // Coarsely rounded synthetic percentages are rejected.
  assert.equal(agyObservedCompactThreshold({ version: '1.6.0', inputTokens: 200000, usedPercentage: 30.4 }, 1000000), undefined);
  // Explicit AGY_CLI_AUTO_COMPACT_OVERRIDE keeps override precedence and metadata.
  assert.deepEqual(
    agyCompactThreshold('Gemini Neon (XHigh)', 1048576, '300K', { version: '1.6.0', inputTokens: 150000, usedPercentage: 50 }),
    { tokens: 300000, source: 'override', override: '300K' },
  );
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

test('Settings auto-compact threshold parsing, validation, preview, and persistence for all three CLIs', () => {
  // Claude Code: token counts >= 100,000 → CLAUDE_CODE_AUTO_COMPACT_WINDOW; percentages 1–100% → CLAUDE_AUTOCOMPACT_PCT_OVERRIDE.
  assert.deepEqual(parseClaudeAutoCompact('200K'), { kind: 'window', tokens: 200_000 });
  assert.deepEqual(parseClaudeAutoCompact('0.5M'), { kind: 'window', tokens: 500_000 });
  assert.deepEqual(parseClaudeAutoCompact('100000'), { kind: 'window', tokens: 100_000 });
  assert.deepEqual(parseClaudeAutoCompact('80%'), { kind: 'percent', percent: '80' });
  assert.deepEqual(claudeAutoCompactEnv('200K'), { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' });
  assert.deepEqual(claudeAutoCompactEnv('75%'), { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '75' });
  for (const bad of ['', '99999', '0%', '0.5%', '101%', 'abc', '-200K']) {
    assert.equal(parseClaudeAutoCompact(bad), undefined, bad);
    assert.equal(claudeAutoCompactEnv(bad), undefined, bad);
  }
  assert.equal(autoCompactThresholdProblem('claude', ''), undefined);
  assert.equal(autoCompactThresholdProblem('claude', '50K'), 'prefs.autoCompactClaudeInvalid');
  assert.equal(autoCompactEffectPreview('claude', '200K'), 'CLAUDE_CODE_AUTO_COMPACT_WINDOW=200000');
  assert.equal(autoCompactEffectPreview('claude', '80%'), 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE=80');

  // Antigravity CLI: AGY_CLI_AUTO_COMPACT_OVERRIDE tokens or percentage (<= 100%).
  for (const good of ['300K', '50k', '0.5M', '500000', '80%', '12.5%']) assert.equal(parseAgyAutoCompact(` ${good} `), good);
  for (const bad of ['', '0', '0%', '101%', 'abc', '5 K']) assert.equal(parseAgyAutoCompact(bad), undefined, bad);
  assert.equal(autoCompactThresholdProblem('agy', '150%'), 'prefs.autoCompactAgyInvalid');
  assert.equal(autoCompactEffectPreview('agy', '300K'), 'AGY_CLI_AUTO_COMPACT_OVERRIDE=300K');

  // Codex CLI: integer tokens >= 1,000 for -c model_auto_compact_token_limit (no percentages).
  assert.equal(parseCodexAutoCompact('200K'), 200_000);
  assert.equal(parseCodexAutoCompact('0.25M'), 250_000);
  assert.equal(parseCodexAutoCompact('1000'), 1_000);
  for (const bad of ['', '999', '0', '80%', 'abc']) assert.equal(parseCodexAutoCompact(bad), undefined, bad);
  assert.equal(autoCompactThresholdProblem('codex', '80%'), 'prefs.autoCompactCodexInvalid');
  assert.equal(autoCompactEffectPreview('codex', '200K'), '-c model_auto_compact_token_limit=200000');

  // Normalization & desktop-state persistence drop invalid entries while keeping valid ones.
  assert.deepEqual(autoCompactThresholdsOf({ claude: ' 200K ', agy: '80%', codex: '150K' }), { claude: '200K', agy: '80%', codex: '150K' });
  assert.deepEqual(autoCompactThresholdsOf({ claude: '50K', agy: '150%', codex: '80%' }), { claude: '', agy: '', codex: '' });
  assert.deepEqual(defaultSessionOptions.autoCompactThresholds, { claude: '', agy: '', codex: '' });
  const loaded = loadDesktopState({ getItem: () => JSON.stringify({ autoCompactThresholds: { claude: '80%', agy: '300K', codex: 'bad' } }) });
  assert.deepEqual(loaded.autoCompactThresholds, { claude: '80%', agy: '300K', codex: '' });
});
