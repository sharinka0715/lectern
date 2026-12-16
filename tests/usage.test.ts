import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Transport } from '../src/backend/transport';
import { listUsageFiles, parseUsageListing, parseUsageReads, readUsageFiles, USAGE_AWK, usageBatches, usageSession } from '../src/backend/usage-scan';
import { UsageService, usagePlans, type UsageScanner } from '../src/main/usage-service';
import { bucketDay, groupUsage, priceId, requestCost, type PriceTable, type UsageRequest } from '../src/shared/usage';

const posix = process.platform !== 'win32';
const SESSION = '11111111-2222-4333-8444-555555555555';
const OTHER = '66666666-2222-4333-8444-555555555555';

/** An assistant record as Claude Code 2.1.340 writes it (key order of tests/fixtures/background-count-2.1.341). */
function assistant(id: string, at: string, usage: Record<string, unknown>, content: unknown[] = [{ type: 'text', text: 'OK.' }], model = 'claude-opus-5-5') {
  return JSON.stringify({ parentUuid: null, isSidechain: false, message: { id, type: 'message', role: 'assistant', model, content, stop_reason: 'end_turn', usage },
    requestId: `req_${id}`, type: 'assistant', uuid: `u-${id}-${at}`, timestamp: at, cwd: '/work/app', sessionId: SESSION, version: '2.1.340' }) + '\n';
}
const usage = (input: number, write: number, read: number, output: number, hour = 0, thinking = 0) => ({ input_tokens: input, cache_creation_input_tokens: write,
  cache_read_input_tokens: read, output_tokens: output, output_tokens_details: { thinking_tokens: thinking }, cache_creation: { ephemeral_1h_input_tokens: hour, ephemeral_5m_input_tokens: write - hour },
  iterations: [{ type: 'message', input_tokens: 999999, output_tokens: 999999 }] });
const user = (text: string) => JSON.stringify({ parentUuid: null, type: 'user', message: { role: 'user', content: text }, uuid: 'x', timestamp: '2026-12-01T00:00:00.000Z', cwd: '/work/app' }) + '\n';

const awks = ['awk', 'mawk', 'gawk', 'busybox'].filter(name => posix && spawnSync('sh', ['-c', `command -v ${name}`]).status === 0);
function runAwk(awk: string, input: string) {
  const [command, ...args] = awk === 'busybox' ? ['busybox', 'awk'] : [awk];
  return execFileSync(command, [...args, '-v', `WANT=${Buffer.byteLength(input)}`, USAGE_AWK], { input, env: { ...process.env, LC_ALL: 'C' } }).toString();
}

test('the awk prints each request once, from the record\'s own usage, and stops before an unfinished line', { skip: !posix }, () => {
  const text = user('hi') + assistant('msg_1', '2026-12-01T10:00:00.000Z', usage(10, 600, 2400, 24, 100, 5), [{ type: 'tool_use', id: 't', name: 'X', input: { usage: { input_tokens: 7 }, model: 'fake', timestamp: 'x' } }])
    + assistant('msg_1', '2026-12-01T10:00:01.000Z', usage(10, 600, 2400, 24, 100, 5))
    + assistant('msg_2', '2026-12-01T11:00:00.000Z', usage(0, 0, 0, 0), [], '<synthetic>')
    + assistant('msg_3', '2026-12-01T12:00:00.000Z', usage(1, 2, 3, 4));
  for (const awk of awks) {
    const plans = [{ path: `./p/${SESSION}.jsonl`, offset: 0, size: text.length }];
    const reads = parseUsageReads(`S\t./p/${SESSION}.jsonl\n${runAwk(awk, text)}`, plans);
    assert.equal(reads.length, 1, awk);
    assert.deepEqual(reads[0].requests.map(r => [r.id, r.input, r.cacheWrite5m, r.cacheWrite1h, r.cacheRead, r.output, r.reasoning, r.model]),
      [['msg_1', 10, 500, 100, 2400, 24, 5, 'claude-opus-5-5'], ['msg_3', 1, 2, 0, 3, 4, 0, 'claude-opus-5-5']], awk);
    assert.equal(reads[0].consumed, Buffer.byteLength(text), awk);
    assert.equal(reads[0].cwd, '/work/app', awk);
    // Without its newline the last record may still be being written: it is read next time, from its start.
    const cut = text.slice(0, -1);
    const partial = parseUsageReads(`S\t./p/${SESSION}.jsonl\n${runAwk(awk, cut)}`, plans)[0];
    assert.deepEqual(partial.requests.map(r => r.id), ['msg_1'], awk);
    assert.equal(partial.consumed, text.lastIndexOf('{"parentUuid"'), awk);
  }
});

test('a machine\'s transcripts are listed and read where they grew', { skip: !posix }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'lectern-usage-'));
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = root;
  try {
    const project = join(root, 'projects', '-work-app');
    await mkdir(join(project, SESSION, 'subagents'), { recursive: true });
    await writeFile(join(project, `${SESSION}.jsonl`), assistant('msg_a', '2026-12-01T10:00:00.000Z', usage(1, 0, 0, 1)));
    await writeFile(join(project, SESSION, 'subagents', 'agent-a1.jsonl'), assistant('msg_b', '2026-12-01T10:00:00.000Z', usage(2, 0, 0, 2)));
    await writeFile(join(project, 'notes.jsonl'), assistant('msg_c', '2026-12-01T10:00:00.000Z', usage(3, 0, 0, 3)));
    const size = Buffer.byteLength(assistant('msg_a', '2026-12-01T10:00:00.000Z', usage(1, 0, 0, 1)));
    const transport = new Transport(), target = { kind: 'local' as const };
    const listing = await listUsageFiles(transport, target);
    assert.equal(listing.config, root);
    assert.deepEqual(listing.files.map(file => file.path).sort(), [`./-work-app/${SESSION}.jsonl`, `./-work-app/${SESSION}/subagents/agent-a1.jsonl`]);
    assert.equal(usageSession(`./-work-app/${SESSION}/subagents/agent-a1.jsonl`), SESSION);

    const scanner: UsageScanner = { list: t => listUsageFiles(transport, t), read: (t, plans) => readUsageFiles(transport, t, plans) };
    const reads: string[][] = [];
    const counting: UsageScanner = { list: scanner.list, read: async (t, plans) => { reads.push(plans.map(plan => `${plan.path}@${plan.offset}`)); return scanner.read(t, plans); } };
    const service = new UsageService(join(root, 'cache'), counting, () => {});
    let report = await service.refresh([target]);
    assert.equal(report.buckets.reduce((sum, b) => sum + b.requests, 0), 2);
    // Appended: only the new bytes are read. A resumed copy repeating msg_a counts once.
    await appendFile(join(project, `${SESSION}.jsonl`), assistant('msg_d', '2026-12-02T10:00:00.000Z', usage(4, 0, 0, 4)));
    await writeFile(join(project, `${OTHER}.jsonl`), assistant('msg_a', '2026-12-01T10:00:00.000Z', usage(1, 0, 0, 1)));
    reads.length = 0;
    report = await service.refresh([target], true);
    assert.deepEqual(reads.flat().sort(), [`./-work-app/${OTHER}.jsonl@0`, `./-work-app/${SESSION}.jsonl@${size}`].sort());
    assert.deepEqual(groupUsage(report.buckets, b => b.session).map(row => [row.key, row.totals.requests]).sort(), [[SESSION, 3]]);
    // Kept on disk: a new service starts from there, and a transcript removed since still counts.
    await service.flush();
    await rm(join(project, `${SESSION}.jsonl`));
    const again = new UsageService(join(root, 'cache'), counting, () => {});
    await again.load();
    reads.length = 0;
    report = await again.refresh([target], true);
    assert.deepEqual(reads, []);
    assert.equal(report.buckets.reduce((sum, b) => sum + b.requests, 0), 3);
    assert.equal((await readdir(join(root, 'cache'))).filter(name => name.endsWith('.json.gz')).length, 1);
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test('the listing keeps only transcripts, and plans read a replaced or shortened file again', () => {
  const listing = parseUsageListing(`C\t/home/u/.claude\nF 5 100 ./-a/${SESSION}.jsonl\nF 6 50 ./-a/../x.jsonl\nF 7 10 ./-a/${OTHER}.jsonl\nF 8 0 ./-a/${SESSION}/subagents/agent-x.jsonl\n`);
  assert.deepEqual(listing.files.map(file => file.inode), ['5', '7', '8']);
  const entry = (inode: string, consumed: number) => ({ inode, size: consumed, consumed, cwd: '', rows: [] });
  assert.deepEqual(usagePlans(listing, { [`./-a/${SESSION}.jsonl`]: entry('5', 40), [`./-a/${OTHER}.jsonl`]: entry('9', 4) }),
    [{ path: `./-a/${SESSION}.jsonl`, offset: 40, size: 100 }, { path: `./-a/${OTHER}.jsonl`, offset: 0, size: 10 }]);
  assert.deepEqual(usagePlans(listing, { [`./-a/${SESSION}.jsonl`]: entry('5', 200) })[0], { path: `./-a/${SESSION}.jsonl`, offset: 0, size: 100 });
  assert.deepEqual(usageBatches([{ path: 'a', offset: 0, size: 10 }, { path: 'b', offset: 0, size: 10 }], 1e6, 15).map(batch => batch.length), [1, 1]);
  assert.throws(() => parseUsageListing('nothing'));
});

test('models are priced as OpenRouter lists them, long prompts at their tier', () => {
  const prices: PriceTable = { source: '', fetchedAt: '', unit: '', models: {
    'anthropic/claude-opus-5.5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 },
    'anthropic/claude-3.5-sonnet': { input: 3, output: 15 },
    'anthropic/claude-haiku-5.5': { input: 1, output: 5, tiers: [{ minPromptTokens: 100, input: 2, output: 10 }] },
    'openai/gpt-5.6-sol': { input: 5, output: 30 },
  } };
  assert.equal(priceId('claude', 'claude-opus-5-5', prices), 'anthropic/claude-opus-5.5');
  assert.equal(priceId('claude', 'claude-opus-5-5-20261201', prices), 'anthropic/claude-opus-5.5');
  assert.equal(priceId('claude', 'us.anthropic.claude-opus-5-5-v1:0', prices), 'anthropic/claude-opus-5.5');
  assert.equal(priceId('claude', 'claude-opus-5-5@20261201', prices), 'anthropic/claude-opus-5.5');
  assert.equal(priceId('claude', 'claude-opus-5-5[1m]', prices), 'anthropic/claude-opus-5.5');
  assert.equal(priceId('claude', 'claude-3-5-sonnet-20241022', prices), 'anthropic/claude-3.5-sonnet');
  assert.equal(priceId('codex', 'gpt-5.6-sol', prices), 'openai/gpt-5.6-sol');
  assert.equal(priceId('claude', '<synthetic>', prices), undefined);
  assert.equal(priceId('claude', 'some-proxy-model', prices), undefined);
  const request = (model: string, parts: Partial<UsageRequest>): UsageRequest => ({ id: 'x', at: '2026-12-01T00:00:00.000Z', model, input: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, reasoning: 0, ...parts });
  const close = (a: number | undefined, b: number) => assert.ok(a !== undefined && Math.abs(a - b) < 1e-12, `${a} ≠ ${b}`);
  close(requestCost('claude', request('claude-opus-5-5', { input: 1e6, cacheWrite5m: 1e6, cacheWrite1h: 1e6, cacheRead: 1e6, output: 1e6 }), prices), 4 + 5 + 8 + 0.2 + 20);
  // No cache prices listed: reads at input, 5-minute writes at 1.25×, hour writes at 2×.
  close(requestCost('claude', request('claude-3-5-sonnet', { cacheRead: 1e6, cacheWrite5m: 1e6, cacheWrite1h: 1e6 }), prices), 3 + 3.75 + 6);
  close(requestCost('claude', request('claude-haiku-5-5', { input: 100, output: 1e6 }), prices), 100 / 1e6 + 5);
  close(requestCost('claude', request('claude-haiku-5-5', { input: 101, output: 1e6 }), prices), 202 / 1e6 + 10);
  assert.equal(requestCost('claude', request('unknown', { input: 1 }), prices), undefined);
});

test('the committed price table has the current Claude models', () => {
  assert.ok(priceId('claude', 'claude-opus-5-5'));
  assert.ok(priceId('claude', 'claude-sonnet-5-5'));
  assert.ok(priceId('claude', 'claude-haiku-5-5'));
});

test('hour buckets fall on the local day of their offset', () => {
  assert.equal(bucketDay('2026-12-01T20', 8 * 60), '2026-12-02');
  assert.equal(bucketDay('2026-12-01T03', -5 * 60), '2026-11-30');
  assert.equal(bucketDay('2026-12-01T03', 0), '2026-12-01');
});
