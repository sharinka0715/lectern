#!/usr/bin/env node
// Refreshes src/shared/model-prices.json from OpenRouter's public model list (https://openrouter.ai/api/v1/models):
// the per-token prices of the Anthropic, OpenAI and Google models, which the usage page (Settings → Usage) uses to
// estimate what the recorded tokens would cost through the API. Run by hand and commit the result:
//   node scripts/update-model-prices.mjs            (fetches)
//   node scripts/update-model-prices.mjs models.json (from a file saved before)
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const out = fileURLToPath(new URL('../src/shared/model-prices.json', import.meta.url));
const PROVIDERS = /^(anthropic|openai|google)\//;
const FIELDS = { prompt: 'input', completion: 'output', input_cache_read: 'cacheRead', input_cache_write: 'cacheWrite', input_cache_write_1h: 'cacheWrite1h', internal_reasoning: 'reasoning' };

/** Per token, as OpenRouter writes it (a decimal string), to dollars per million tokens. */
function perMillion(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.round(number * 1e6 * 1e6) / 1e6 : undefined;
}
function prices(pricing) {
  const result = {};
  for (const [from, to] of Object.entries(FIELDS)) {
    const value = perMillion(pricing?.[from]);
    if (value !== undefined) result[to] = value;
  }
  return result;
}

const text = process.argv[2] ? await readFile(process.argv[2], 'utf8')
  : await (await fetch('https://openrouter.ai/api/v1/models', { headers: { 'user-agent': 'lectern-price-update' } })).text();
const models = JSON.parse(text).data;
if (!Array.isArray(models)) throw new Error('Unexpected response: no data list');
const table = {};
for (const model of models.sort((a, b) => a.id.localeCompare(b.id))) {
  if (!PROVIDERS.test(model.id) || model.id.includes(':')) continue;
  const base = prices(model.pricing);
  if (base.input === undefined || base.output === undefined) continue;
  const tiers = (model.pricing.overrides ?? []).flatMap(tier => Number.isSafeInteger(tier?.min_prompt_tokens)
    ? [{ minPromptTokens: tier.min_prompt_tokens, ...prices(tier) }] : []);
  table[model.id] = { ...base, ...tiers.length && { tiers } };
}
const date = new Date().toISOString().slice(0, 10);
await writeFile(out, JSON.stringify({ source: 'https://openrouter.ai/api/v1/models', fetchedAt: date, unit: 'USD per 1M tokens', models: table }, null, 1) + '\n');
console.log(`${Object.keys(table).length} models written to ${out}`);
