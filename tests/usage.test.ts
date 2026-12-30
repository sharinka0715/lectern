import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { watchUsage } from '../src/renderer/usage-reader';
import { Transport } from '../src/backend/transport';
import { AGY_USAGE_AWK, CODEX_USAGE_AWK, listUsageFiles, parseUsageListing, parseUsageReads, readUsageFiles, USAGE_AWK, usageBatches, usageSession } from '../src/backend/usage-scan';
import { UsageService, usagePlans, type UsageScanner } from '../src/main/usage-service';
import { bucketDay, groupUsage, priceId, requestCost, requestPricer, type PriceTable, type UsageProgress, type UsageReport, type UsageRequest } from '../src/shared/usage';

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
function runAwk(awk: string, input: string, program = USAGE_AWK, vars: Record<string, string> = {}) {
  const [command, ...args] = awk === 'busybox' ? ['busybox', 'awk'] : [awk];
  const assigned = Object.entries({ WANT: String(Buffer.byteLength(input)), FILE: 'f', STATE: '', BASE: '0', ...vars }).flatMap(([name, value]) => ['-v', `${name}=${value}`]);
  return execFileSync(command, [...args, ...assigned, program], { input, env: { ...process.env, LC_ALL: 'C' } }).toString();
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
  const previous = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CODEX_HOME: process.env.CODEX_HOME, HOME: process.env.HOME };
  // Codex and Antigravity are listed too: their folders (none here) are in the sandbox, never the real ones.
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: root, CODEX_HOME: join(root, 'codex'), HOME: join(root, 'home') });
  try {
    const project = join(root, 'projects', '-work-app');
    await mkdir(join(project, SESSION, 'subagents'), { recursive: true });
    await writeFile(join(project, `${SESSION}.jsonl`), assistant('msg_a', '2026-12-01T10:00:00.000Z', usage(1, 0, 0, 1)));
    await writeFile(join(project, SESSION, 'subagents', 'agent-a1.jsonl'), assistant('msg_b', '2026-12-01T10:00:00.000Z', usage(2, 0, 0, 2)));
    await writeFile(join(project, 'notes.jsonl'), assistant('msg_c', '2026-12-01T10:00:00.000Z', usage(3, 0, 0, 3)));
    const size = Buffer.byteLength(assistant('msg_a', '2026-12-01T10:00:00.000Z', usage(1, 0, 0, 1)));
    const transport = new Transport(), target = { kind: 'local' as const };
    const listing = await listUsageFiles(transport, target);
    assert.equal(listing.config, join(root, 'projects'));
    assert.deepEqual(listing.files.map(file => file.path).sort(), [`./-work-app/${SESSION}.jsonl`, `./-work-app/${SESSION}/subagents/agent-a1.jsonl`]);
    assert.equal(usageSession('claude', `./-work-app/${SESSION}/subagents/agent-a1.jsonl`), SESSION);

    const scanner: UsageScanner = { list: (t, cli) => listUsageFiles(transport, t, cli), read: (t, plans, cli) => readUsageFiles(transport, t, plans, cli) };
    const reads: string[][] = [];
    const counting: UsageScanner = { list: scanner.list, read: async (t, plans, cli) => { reads.push(plans.map(plan => `${plan.path}@${plan.offset}`)); return scanner.read(t, plans, cli); } };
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
    assert.equal((await readdir(join(root, 'cache'))).filter(name => name.startsWith('claude-') && name.endsWith('.json.gz')).length, 1);
  } finally {
    for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await rm(root, { recursive: true, force: true });
  }
});

test('concurrent tabs share one scan, no-op scans do not replace caches and metadata changes regroup requests', async t => {
  const root = await mkdtemp(join(tmpdir(), 'lectern-usage-refresh-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = './' + SESSION + '/.system_generated/logs/transcript.jsonl';
  let lists = 0, reads = 0, cwd = '/one';
  const scanner: UsageScanner = {
    async list(_target, cli) {
      lists++;
      return { config: cli, files: cli === 'agy' ? [{ path: file, inode: '1', size: 150 }] : [], meta: { [file]: { cwd } } };
    },
    async read() {
      reads++;
      return [{ path: file, consumed: 150, state: '', cwd: '', requests: [{ id: 'q', at: '2026-01-01T08:00:00Z',
        model: 'unknown', input: 1, output: 1, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, reasoning: 0 }] }];
    },
  };
  const notifications: UsageProgress[] = [];
  const service = new UsageService(root, scanner, progress => notifications.push(progress));
  const target = { kind: 'local' as const }, scan = () => service.refresh([target, target], true);
  const [before] = await Promise.all([scan(), scan(), service.load()]);
  assert.deepEqual([lists, reads], [3, 1]);
  const files = await readdir(root);
  const stamps = () => Promise.all(files.map(async name => (await stat(join(root, name))).ino));
  const saved = await stamps();
  const again = await scan();
  assert.deepEqual(await stamps(), saved);
  assert.equal(again.buckets[0], before.buckets[0]);
  assert.equal(again.revision, before.revision);
  assert.equal(notifications.at(-1)?.revision, again.revision);
  assert.ok(notifications.every(progress => !('buckets' in progress)), 'scan progress never broadcasts bucket contents');
  assert.deepEqual(notifications.at(-1)?.machines.map(item => item.state), ['ok', 'ok', 'ok']);
  cwd = '/two';
  const regrouped = await scan();
  assert.equal(regrouped.buckets[0].cwd, cwd);
  assert.ok(regrouped.revision > before.revision);
  assert.equal(before.buckets[0].cwd, '/one');
  assert.equal(reads, 1);
  const restarted = new UsageService(root, scanner, () => {});
  await restarted.load();
  assert.equal(restarted.report().buckets[0].cwd, cwd);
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
  const cached = requestPricer('claude', prices);
  for (const input of [101, 50, 100, 101]) {
    const item = request('claude-haiku-5-5', { input, output: 1e6 });
    close(cached(item), requestCost('claude', item, prices)!);
    assert.equal(cached(request('unknown', { input })), undefined);
  }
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

const CODEX_FILE = `./sessions/2026/12/01/rollout-2026-12-01T10-00-00-${OTHER}.jsonl`;
const codexLine = (ordinal: number, type: string, payload: Record<string, unknown>) =>
  JSON.stringify({ timestamp: `2026-12-01T10:00:${String(ordinal).padStart(2, '0')}.000Z`, ordinal, type, payload }) + '\n';
const tokenCount = (ordinal: number, total: number, last: Record<string, number>) => codexLine(ordinal, 'event_msg', { type: 'token_count', info: {
  total_token_usage: { input_tokens: total, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: total },
  last_token_usage: { cache_write_input_tokens: 0, reasoning_output_tokens: 0, ...last, total_tokens: 0 }, model_context_window: 190000 }, rate_limits: null });

test('Codex: one request per moved thread sum, its cached input taken out, the model of the latest turn', { skip: !posix }, () => {
  const text = codexLine(0, 'session_meta', { id: OTHER, cwd: '/work/app', parent_thread_id: SESSION, source: 'cli' })
    + codexLine(1, 'turn_context', { cwd: '/work/app', model: 'gpt-5.6-sol', permission_profile: { model: 'not-this' } })
    + tokenCount(2, 1500, { input_tokens: 1200, cached_input_tokens: 1000, output_tokens: 300, reasoning_output_tokens: 100 })
    + tokenCount(3, 1500, { input_tokens: 1200, cached_input_tokens: 1000, output_tokens: 300, reasoning_output_tokens: 100 }) // repeated (quota refresh)
    + codexLine(4, 'turn_context', { cwd: '/work/app', model: 'gpt-5.6-terra' })
    + tokenCount(5, 2000, { input_tokens: 400, cached_input_tokens: 0, cache_write_input_tokens: 100, output_tokens: 100 });
  for (const awk of awks) {
    const plans = [{ path: CODEX_FILE, offset: 0, size: text.length }];
    const [read] = parseUsageReads(`S\t${CODEX_FILE}\n${runAwk(awk, text, CODEX_USAGE_AWK, { FILE: 'r1' })}`, plans);
    assert.deepEqual(read.requests.map(r => [r.id, r.model, r.input, r.cacheRead, r.cacheWrite5m, r.output, r.reasoning]),
      [['r1:2', 'gpt-5.6-sol', 200, 1000, 0, 300, 100], ['r1:5', 'gpt-5.6-terra', 300, 0, 100, 100, 0]], awk);
    assert.equal(read.cwd, '/work/app', awk);
    assert.equal(read.state, `gpt-5.6-terra|2000|${SESSION}`, awk);
    assert.equal(usageSession('codex', CODEX_FILE, read.state), SESSION, 'a subagent counts for its parent');
    // A later read goes on from that state: the same sum again is not a new request.
    const more = tokenCount(6, 2000, { input_tokens: 400, output_tokens: 100 }) + tokenCount(7, 2600, { input_tokens: 500, output_tokens: 100 });
    const [next] = parseUsageReads(`S\t${CODEX_FILE}\n${runAwk(awk, more, CODEX_USAGE_AWK, { FILE: 'r1', STATE: read.state, BASE: String(text.length) })}`, [{ path: CODEX_FILE, offset: text.length, size: text.length + more.length }]);
    assert.deepEqual(next.requests.map(r => [r.id, r.model]), [['r1:7', 'gpt-5.6-terra']], awk);
  }
  assert.equal(usageSession('codex', `./archived_sessions/rollout-2026-12-01T10-00-00-${OTHER}_${SESSION}.jsonl.zst`), OTHER);
});

test('Antigravity: each model step and compaction, cache reads out of the input, ids by byte offset', { skip: !posix }, () => {
  const step = (index: number, type: string, extra: Record<string, unknown>) => JSON.stringify({ step_index: index, source: 'MODEL', type, status: 'DONE', created_at: '2026-12-01T10:00:00Z', ...extra }) + '\n';
  const text = step(0, 'USER_INPUT', { content: 'hi "input_tokens":5' })
    + step(1, 'PLANNER_RESPONSE', { model: 'gemini-4-neon-high', input_tokens: 12000, cache_read_tokens: 2000, output_tokens: 50, content: 'ok' })
    + step(2, 'CHECKPOINT', { input_tokens: 9000, cache_read_tokens: 0, output_tokens: 700, content: '# Resuming' })
    + step(3, 'PLANNER_RESPONSE', { model: 'gemini-4-neon-high', input_tokens: 0, cache_read_tokens: 0, output_tokens: 0 });
  const path = `./${SESSION}/.system_generated/logs/transcript.jsonl`;
  for (const awk of awks) {
    const [read] = parseUsageReads(`S\t${path}\n${runAwk(awk, text, AGY_USAGE_AWK, { FILE: SESSION, BASE: '100' })}`, [{ path, offset: 100, size: 100 + text.length }]);
    const second = 100 + Buffer.byteLength(text.split('\n')[0]) + 1;
    assert.deepEqual(read.requests.map(r => [r.id, r.model, r.input, r.cacheRead, r.output]),
      [[`${SESSION}:${second}`, 'gemini-4-neon-high', 10000, 2000, 50], [`${SESSION}:${second + Buffer.byteLength(text.split('\n')[1]) + 1}`, 'gemini-4-neon-high', 9000, 0, 700]], awk);
    assert.equal(read.state, 'gemini-4-neon-high', awk);
  }
  assert.equal(usageSession('agy', path), SESSION);
});

test('a Codex transcript compressed after a week is read whole once, and its requests count once', { skip: !posix || spawnSync('sh', ['-c', 'command -v zstd']).status !== 0 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'lectern-usage-codex-'));
  const previous = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CODEX_HOME: process.env.CODEX_HOME, HOME: process.env.HOME };
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex'), HOME: join(root, 'home') });
  try {
    const day = join(root, 'codex', 'sessions', '2026', '12', '01');
    await mkdir(day, { recursive: true });
    const file = join(day, `rollout-2026-12-01T10-00-00-${OTHER}.jsonl`);
    await writeFile(file, codexLine(0, 'session_meta', { id: OTHER, cwd: '/work/app' }) + codexLine(1, 'turn_context', { model: 'gpt-5.6-sol' })
      + tokenCount(2, 10, { input_tokens: 5, output_tokens: 5 }) + tokenCount(3, 20, { input_tokens: 5, output_tokens: 5 }));
    const transport = new Transport(), target = { kind: 'local' as const };
    const scanner: UsageScanner = { list: (t, cli) => listUsageFiles(transport, t, cli), read: (t, plans, cli) => readUsageFiles(transport, t, plans, cli) };
    const service = new UsageService(join(root, 'cache'), scanner, () => {});
    const count = (report: Awaited<ReturnType<UsageService['refresh']>>) => report.buckets.filter(b => b.cli === 'codex').reduce((sum, b) => sum + b.requests, 0);
    assert.equal(count(await service.refresh([target])), 2);
    execFileSync('zstd', ['-q', '--rm', file]);
    const report = await service.refresh([target], true);
    assert.equal(count(report), 2);
    assert.equal(report.machines.find(m => m.cli === 'codex')?.files, 2);
  } finally {
    for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await rm(root, { recursive: true, force: true });
  }
});

test('Antigravity model ids with a reasoning level price as the model', () => {
  const prices: PriceTable = { source: '', fetchedAt: '', unit: '', models: { 'google/gemini-4-neon': { input: 3, output: 15 } } };
  assert.equal(priceId('agy', 'gemini-4-neon-high', prices), 'google/gemini-4-neon');
  assert.equal(priceId('agy', 'Gemini 4 Neon (High)', prices), 'google/gemini-4-neon');
  assert.equal(priceId('agy', 'gemini-fake', prices), undefined);
});

test('Antigravity: the folder and parent conversation come from its summaries index', { skip: !posix || spawnSync('sh', ['-c', 'command -v sqlite3 || command -v python3']).status !== 0 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'lectern-usage-agy-'));
  const previous = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CODEX_HOME: process.env.CODEX_HOME, HOME: process.env.HOME };
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex'), HOME: root });
  try {
    const agy = join(root, '.gemini', 'antigravity-cli');
    for (const id of [SESSION, OTHER]) await mkdir(join(agy, 'brain', id, '.system_generated', 'logs'), { recursive: true });
    const line = JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-01T10:00:00Z', model: 'gemini-4-neon', input_tokens: 10, cache_read_tokens: 0, output_tokens: 5 }) + '\n';
    for (const id of [SESSION, OTHER]) await writeFile(join(agy, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl'), line);
    const sql = `create table conversation_summaries (conversation_id text, workspace_uris text, parent_conversation_id text);
insert into conversation_summaries values ('${SESSION}', '["file:///work/my%20app"]', null), ('${OTHER}', '["file:///work/my%20app"]', '${SESSION}');`;
    execFileSync('python3', ['-c', 'import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.executescript(sys.stdin.read()); c.commit()', join(agy, 'conversation_summaries.db')], { input: sql });
    const transport = new Transport(), target = { kind: 'local' as const };
    const listing = await listUsageFiles(transport, target, 'agy');
    assert.equal(listing.files.length, 2);
    const path = (id: string) => `./${id}/.system_generated/logs/transcript.jsonl`;
    assert.deepEqual(listing.meta?.[path(OTHER)], { cwd: '/work/my app', parent: SESSION });
    const scanner: UsageScanner = { list: (t, cli) => listUsageFiles(transport, t, cli), read: (t, plans, cli) => readUsageFiles(transport, t, plans, cli) };
    const report = await new UsageService(join(root, 'cache'), scanner, () => {}).refresh([target]);
    const agyBuckets = report.buckets.filter(b => b.cli === 'agy');
    assert.deepEqual(groupUsage(agyBuckets, b => `${b.session} ${b.cwd}`).map(row => [row.key, row.totals.requests]), [[`${SESSION} /work/my app`, 2]]);
  } finally {
    for (const [name, value] of Object.entries(previous)) if (value === undefined) delete process.env[name]; else process.env[name] = value;
    await rm(root, { recursive: true, force: true });
  }
});

test('usage pane coalesces advances in flight, preserves status-only data and ignores late reads after close', async () => {
  const shown: UsageReport[] = [], errors: unknown[] = [];
  const reads: ((value: UsageReport) => void)[] = [];
  let notify!: (progress: UsageProgress) => void, stopped = false;
  const report = (revision: number): UsageReport => ({ revision, buckets: [], machines: [], priceSource: '', pricesFetchedAt: '' });
  const stop = watchUsage({
    usageReport: () => new Promise(resolve => { reads.push(resolve); }),
    onUsageChanged: listener => { notify = listener; return () => { stopped = true; }; },
  }, value => shown.push(value), error => errors.push(error));
  assert.equal(reads.length, 1, 'opening the pane loads its cache');
  for (let revision = 1; revision <= 50; revision++) notify({ revision, machines: [] });
  assert.equal(reads.length, 1, 'at most one report in flight');
  reads[0](report(0));
  await Promise.resolve();
  assert.equal(shown.length, 0, 'no stale counts while catching up');
  assert.equal(reads.length, 2);
  const data = report(50);
  notify({ revision: 50, machines: [{ machine: 'local', cli: 'agy', state: 'scanning' }] });
  reads[1](data);
  await Promise.resolve();
  assert.equal(shown.at(-1)?.machines[0].state, 'scanning');
  notify({ revision: 50, machines: [{ machine: 'local', cli: 'agy', state: 'ok' }] });
  assert.equal(shown.at(-1)?.buckets, data.buckets);
  assert.equal(shown.at(-1)?.machines[0].state, 'ok');
  notify({ revision: 49, machines: [] });
  assert.equal(reads.length, 2, 'no full read on machine status or a stale notification');
  notify({ revision: 51, machines: [] });
  stop();
  reads[2](report(51));
  notify({ revision: 52, machines: [] });
  await Promise.resolve();
  assert.equal(stopped, true);
  assert.equal(reads.length, 3);
  assert.deepEqual(shown.map(item => item.revision), [50, 50]);
  assert.deepEqual(errors, []);
});
