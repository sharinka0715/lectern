// Token usage across conversations (Settings → Usage): what each CLI recorded for every model request, summed by
// hour, machine, CLI, model, folder and conversation, with an estimated price from OpenRouter's list
// (model-prices.json, refreshed by scripts/update-model-prices.mjs). The requests are read on each machine
// (backend/usage-scan.ts) and kept in userData (main/usage-service.ts); the renderer only groups the buckets.
import table from './model-prices.json';

export type UsageCli = 'claude' | 'codex' | 'agy';
export const USAGE_CLIS: readonly UsageCli[] = ['claude', 'codex', 'agy'];

/** One model request as its CLI recorded it. `input` is the uncached input only; the cache parts are separate
 * (Codex's input counts its cached part, which is taken out when read). `output` includes any reasoning. */
export interface UsageRequest {
  id: string;
  /** ISO time of the record. */
  at: string;
  model: string;
  input: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
  output: number;
  /** The part of `output` spent reasoning, where the CLI says. */
  reasoning: number;
}

export interface ModelPrice {
  input: number; output: number; cacheRead?: number; cacheWrite?: number; cacheWrite1h?: number; reasoning?: number;
  /** Prices for a request whose prompt is longer than minPromptTokens (the highest such tier applies). */
  tiers?: ({ minPromptTokens: number } & Partial<Omit<ModelPrice, 'tiers'>>)[];
}
export interface PriceTable { source: string; fetchedAt: string; unit: string; models: Record<string, ModelPrice> }
export const PRICES = table as PriceTable;

/** The OpenRouter id a CLI's model name is priced as, if the table has it. Claude Code writes the API's ids
 * (claude-opus-5-5, claude-3-5-sonnet-20241022; Bedrock and Vertex add their own prefix and suffix), Codex
 * OpenAI's (gpt-5.6-sol), Antigravity Google's or the others it routes to. */
export function priceId(cli: UsageCli, model: string, prices: PriceTable = PRICES): string | undefined {
  const name = model.toLowerCase().trim();
  if (!name || name.startsWith('<')) return undefined;
  const candidates: string[] = [];
  const bare = name.replace(/\[[^\]]*\]$/, '').replace(/@.*$/, '').replace(/^(?:[a-z]{2,4}\.)?(?:anthropic|openai|google)[./]/, '')
    .replace(/-v\d+(?::\d+)?$/, '').replace(/-(?:\d{8}|latest)$/, '').replace(/\s*\([^)]*\)\s*$/, '').replace(/\s+/g, '-');
  // Version numbers written with dashes (claude-opus-4-8, claude-3-5-sonnet) are dotted on OpenRouter.
  const dotted = bare.replace(/(?<=(?:^|-)\d+)-(?=\d+(?:-|$))/g, '.');
  const providers = bare.startsWith('claude') ? ['anthropic'] : bare.startsWith('gemini') ? ['google']
    : /^(?:gpt|o\d|codex)/.test(bare) ? ['openai'] : cli === 'claude' ? ['anthropic'] : cli === 'codex' ? ['openai'] : ['google', 'anthropic', 'openai'];
  // A reasoning level or variant after the name (Antigravity's gemini-4-neon-high) prices as the model without it.
  for (let name = dotted, other = bare; ; ) {
    for (const provider of providers) candidates.push(`${provider}/${name}`, `${provider}/${other}`);
    const cut = (text: string) => text.replace(/-(?:low|medium|high|minimal|max|xhigh|thinking|fast)$/, '');
    if (cut(name) === name && cut(other) === other) break;
    name = cut(name); other = cut(other);
  }
  return candidates.find(id => Object.hasOwn(prices.models, id));
}

/** Dollars the request would cost at the table's prices, or undefined for a model it does not list. A cache
 * write lasting an hour without a price of its own is twice the input (Anthropic's rule), a 5-minute one 1.25×. */
export function requestCost(cli: UsageCli, request: UsageRequest, prices: PriceTable = PRICES): number | undefined {
  const id = priceId(cli, request.model, prices);
  return costAtPrice(request, id ? prices.models[id] : undefined);
}

/** One lookup per distinct model during a scan. Token tiers still depend on each request. */
export function requestPricer(cli: UsageCli, prices: PriceTable = PRICES) {
  const models = new Map<string, ModelPrice | undefined>();
  return (request: UsageRequest) => {
    if (!models.has(request.model)) {
      const id = priceId(cli, request.model, prices);
      models.set(request.model, id ? prices.models[id] : undefined);
    }
    return costAtPrice(request, models.get(request.model));
  };
}

function costAtPrice(request: UsageRequest, base?: ModelPrice) {
  if (!base) return undefined;
  const prompt = request.input + request.cacheRead + request.cacheWrite5m + request.cacheWrite1h;
  let tier: NonNullable<ModelPrice['tiers']>[number] | undefined;
  for (const item of base.tiers ?? []) {
    if (prompt > item.minPromptTokens && (!tier || item.minPromptTokens > tier.minPromptTokens)) tier = item;
  }
  const price = tier ? { ...base, ...tier } : base;
  const input = price.input, perToken = (perMillion: number, tokens: number) => perMillion * tokens / 1e6;
  return perToken(input, request.input) + perToken(price.output, request.output)
    + perToken(price.cacheRead ?? input, request.cacheRead)
    + perToken(price.cacheWrite ?? input * 1.25, request.cacheWrite5m)
    + perToken(price.cacheWrite1h ?? input * 2, request.cacheWrite1h);
}

/** Requests summed: one hour (UTC, `2026-12-16T05`) of one conversation's requests to one model. */
export interface UsageBucket {
  hour: string;
  /** The machine's key (renderer/workspace-machines.ts machineKey): `local`, or `["ssh",host,port]`. */
  machine: string;
  cli: UsageCli;
  model: string;
  /** The folder the conversation ran in, as recorded (may be empty). */
  cwd: string;
  /** The conversation's id (a subagent's requests count for the conversation that started it). */
  session: string;
  requests: number;
  input: number; cacheWrite: number; cacheRead: number; output: number; reasoning: number;
  /** Estimated dollars, for the priced requests among them. */
  cost: number;
  /** Requests to a model the price table does not list. */
  unpriced: number;
}

export interface UsageMachineState {
  machine: string;
  cli: UsageCli;
  state: 'scanning' | 'ok' | 'error';
  error?: string;
  /** When the last scan finished (ms). */
  scannedAt?: number;
  files?: number;
  requests?: number;
  /** Compressed transcripts the machine could not read (Codex's `.zst` without zstd there). */
  unreadable?: number;
}

/** Scan progress is broadcast to all windows. Only an open Usage pane needs the buckets. */
export interface UsageProgress {
  /** Advances only when the aggregated data changes, not on status-only refreshes. */
  revision: number;
  machines: UsageMachineState[];
}

export interface UsageReport extends UsageProgress {
  buckets: UsageBucket[];
  pricesFetchedAt: string;
  priceSource: string;
}

/** Adds a request to the bucket map (keyed by everything but the sums). */
export function addToBuckets(buckets: Map<string, UsageBucket>, base: Omit<UsageBucket, 'hour' | 'model' | 'requests' | 'input' | 'cacheWrite' | 'cacheRead' | 'output' | 'reasoning' | 'cost' | 'unpriced'>, request: UsageRequest, cost: number | undefined): void {
  const hour = request.at.slice(0, 13);
  const key = JSON.stringify([hour, base.machine, base.cli, request.model, base.cwd, base.session]);
  let bucket = buckets.get(key);
  if (!bucket) buckets.set(key, bucket = { ...base, hour, model: request.model, requests: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, reasoning: 0, cost: 0, unpriced: 0 });
  bucket.requests++;
  bucket.input += request.input; bucket.cacheWrite += request.cacheWrite5m + request.cacheWrite1h; bucket.cacheRead += request.cacheRead;
  bucket.output += request.output; bucket.reasoning += request.reasoning;
  if (cost === undefined) bucket.unpriced++; else bucket.cost += cost;
}

export interface UsageTotals { requests: number; input: number; cacheWrite: number; cacheRead: number; output: number; reasoning: number; cost: number; unpriced: number }
export const emptyTotals = (): UsageTotals => ({ requests: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, reasoning: 0, cost: 0, unpriced: 0 });
export function addTotals(into: UsageTotals, bucket: UsageTotals): UsageTotals {
  into.requests += bucket.requests; into.input += bucket.input; into.cacheWrite += bucket.cacheWrite; into.cacheRead += bucket.cacheRead;
  into.output += bucket.output; into.reasoning += bucket.reasoning; into.cost += bucket.cost; into.unpriced += bucket.unpriced;
  return into;
}
/** All the tokens a total counts (input of every kind and output). */
export const totalTokens = (totals: UsageTotals) => totals.input + totals.cacheWrite + totals.cacheRead + totals.output;

/** Buckets grouped by a key (a day, a model, a folder…), largest cost first, then most tokens. */
export function groupUsage<K extends string>(buckets: readonly UsageBucket[], key: (bucket: UsageBucket) => K): { key: K; totals: UsageTotals }[] {
  const groups = new Map<K, UsageTotals>();
  for (const bucket of buckets) {
    const name = key(bucket);
    addTotals(groups.get(name) ?? groups.set(name, emptyTotals()).get(name)!, bucket);
  }
  return [...groups].map(([name, totals]) => ({ key: name, totals }))
    .sort((a, b) => b.totals.cost - a.totals.cost || totalTokens(b.totals) - totalTokens(a.totals));
}

/** The local day (`YYYY-MM-DD`) an hour bucket falls on, at a UTC offset in minutes (east positive). */
export function bucketDay(hour: string, offsetMinutes: number): string {
  const at = Date.parse(`${hour}:00:00Z`) + offsetMinutes * 60_000;
  return Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : hour.slice(0, 10);
}
