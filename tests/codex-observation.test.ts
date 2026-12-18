// A running Codex CLI conversation's context, quota and permission mode (src/codex/observation.ts), from real Codex
// 0.177.3 screens and token_count lines (sandbox, ChatGPT sign-in against the loopback fake), and their display.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { codexEndpointBilling, codexExecutionMode, codexObservation, codexQuota, codexRateLimitWindows, codexWindowLabel } from '../src/codex/observation';
import { parseCodexScreen } from '../src/codex/screen';
import { tokenSample } from '../src/codex/transcript';
import { codexCompactThreshold, codexReportedWindow } from '../src/shared/compact-threshold';
import type { ModelCatalog } from '../src/shared/model-catalog';
import { setLocale } from '../src/shared/i18n';
import { SessionTelemetryDisplay } from '../src/renderer/SessionTelemetryDisplay';
import { AgentContext } from '../src/renderer/agents';
import type { SessionSnapshot } from '../src/shared/types';

setLocale('zh-CN');
const text = (path: string) => readFileSync(new URL(`./fixtures/codex/${path}`, import.meta.url), 'utf8');
const lineOf = (path: string) => parseCodexScreen(text(path)).statusLine;
/** The quota sample's newest token_count (the transcript's own reading of it). */
function sampleOf(shape: string) {
  const line = JSON.parse(text(`quota/${shape}.jsonl`).trim().split('\n').at(-1)!);
  return tokenSample(line.payload, line.timestamp, 'r:1');
}
/** The sandbox's list: Fake Model (200,000) as Codex lists it, its context as codexModelCatalog gives it. */
const catalog = (route: NonNullable<ModelCatalog['codex']>['route'] = 'subscription', context: Record<string, unknown> = {}): ModelCatalog => ({
  observedAt: '', defaults: {}, models: [{ value: 'gpt-fake', label: 'Fake Model', efforts: ['low', 'medium', 'high'] }],
  codex: { home: '/home/user/.codex', source: 'bundled', route, provider: route === 'gateway' ? 'fake' : 'openai',
    context: { 'gpt-fake': { window: 200_000, percent: 95, ...context } } } });
// The samples' token_count: 2026-12-12T10:03Z; their resets are hours and days after.
const NOW = Date.parse('2026-12-12T10:05:00Z') / 1000;

test('Codex names a window by its length: 5h, daily, weekly, monthly, annual, else usage', () => {
  assert.deepEqual([300, 290, 1440, 10_080, 43_200, 525_600, 600, undefined].map(minutes => codexWindowLabel(minutes, false)),
    ['5h', '5h', 'daily', 'weekly', 'monthly', 'annual', 'usage', 'usage']);
  assert.equal(codexWindowLabel(600, true), 'secondary usage');
});

test('token_count windows: both, the weekly one alone as the primary, none; another limit is not the status line\'s', () => {
  assert.deepEqual(codexRateLimitWindows(sampleOf('both').rateLimits)?.windows, [
    { label: '5h', usedPercentage: 25, minutes: 300, resetsAt: 1797077010 }, { label: 'weekly', usedPercentage: 40, minutes: 10_080, resetsAt: 1797369810 }]);
  // The real account's shape (research/config-models.md §5.2): primary = the weekly window, no secondary.
  assert.deepEqual(codexRateLimitWindows(sampleOf('weekly').rateLimits)?.windows, [{ label: 'weekly', usedPercentage: 40, minutes: 10_080, resetsAt: 1797369818 }]);
  assert.deepEqual(codexRateLimitWindows(sampleOf('none').rateLimits)?.windows, []);
  assert.equal(codexRateLimitWindows({ limit_id: 'gpt-other', primary: { used_percent: 1, window_minutes: 300 } }), undefined);
  assert.deepEqual(codexRateLimitWindows({ primary: { used_percent: 1, window_minutes: 300 }, plan_type: 'pro' }), { windows: [{ label: '5h', usedPercentage: 1, minutes: 300 }], plan: 'pro' });
});

test('the quota: token_count\'s windows with the status line\'s newer shares; the status line alone before any reply', () => {
  // The same figures: the token_count's exact ones (12.5% used shows "daily 87% left": Codex's own read rounds it).
  assert.deepEqual(codexQuota(lineOf('quota/daily.txt'), sampleOf('daily').rateLimits, NOW)?.windows.map(window => [window.label, window.usedPercentage]),
    [['daily', 12.5], ['weekly', 3]]);
  // Codex read its quota again since the reply (every 60 s): the status line's share, the reset kept while ahead.
  const later = lineOf('quota/both.txt')!;
  const moved = codexQuota({ ...later, fiveHour: { label: '5h', leftPercent: 50, usedPercent: 50 } }, sampleOf('both').rateLimits, NOW)!;
  assert.deepEqual(moved.windows[0], { label: '5h', usedPercentage: 50, minutes: 300, resetsAt: 1797077010 });
  const reset = codexQuota({ ...later, fiveHour: { label: '5h', leftPercent: 99, usedPercent: 1 } }, sampleOf('both').rateLimits, 1797077011)!;
  assert.deepEqual(reset.windows[0], { label: '5h', usedPercentage: 1, minutes: 300 }, 'past its reset: a new period, its reset time unknown');
  // A window the status line still shows but the token_count no longer reports is left out (Codex keeps showing it).
  assert.deepEqual(codexQuota(lineOf('screens/chatgpt-both-limits.txt'), sampleOf('weekly').rateLimits, NOW)?.windows.map(window => window.label), ['weekly']);
  // Before the first reply: the status line's windows, by name, no reset (screens-real/start.txt: 5h and weekly).
  assert.deepEqual(codexQuota(lineOf('screens/real-start.txt'), undefined, NOW)?.windows, [
    { label: '5h', usedPercentage: 9, minutes: 300 }, { label: 'weekly', usedPercentage: 1, minutes: 10_080 }]);
  assert.equal(codexQuota(lineOf('screens/chatgpt-no-limits.txt'), undefined, NOW), undefined);
  assert.deepEqual(codexQuota(lineOf('quota/none.txt'), sampleOf('none').rateLimits, NOW)?.windows, []);
});

test('the context: last_token_usage.total_tokens against W × 95%, the ring full at min(limit, W × 90%)', () => {
  assert.deepEqual(codexCompactThreshold({ window: 272_000, percent: 95 }), { tokens: 244_800, source: 'model' });
  assert.equal(codexReportedWindow({ window: 272_000, percent: 95 }), 258_400);
  assert.equal(codexReportedWindow({ window: 500_000 }), 475_000);
  // A configured limit below the cap is the threshold; above it, the cap still is.
  assert.deepEqual(codexCompactThreshold({ window: 272_000, percent: 95, autoCompactLimit: 200_000, configured: true }),
    { tokens: 200_000, source: 'override', setting: 'model_auto_compact_token_limit = 200000' });
  assert.deepEqual(codexCompactThreshold({ window: 272_000, percent: 95, autoCompactLimit: 900_000, configured: true }), { tokens: 244_800, source: 'model' });
  assert.deepEqual(codexCompactThreshold({ window: 272_000, percent: 95, autoCompactLimit: 220_000 }), { tokens: 220_000, source: 'model' });
  // A model the list hides: W from the window Codex reports.
  assert.deepEqual(codexCompactThreshold(undefined, 258_400), { tokens: 244_800, source: 'estimate' });
  assert.equal(codexCompactThreshold(undefined), undefined);
  const line = codexObservation({ sessionId: 's', line: lineOf('quota/both.txt'), sample: sampleOf('both'), catalog: catalog(), now: NOW })!;
  assert.deepEqual([line.modelId, line.modelName, line.effort, line.contextWindowSize, line.inputTokens, line.compactThreshold],
    ['gpt-fake', 'Fake Model', 'medium', 190_000, 30_120, { tokens: 180_000, source: 'model' }]);
  // No reply yet: the window from the list, the status line's own share.
  const fresh = codexObservation({ sessionId: 's', line: lineOf('screens/real-start.txt'), catalog: catalog(), now: NOW })!;
  assert.deepEqual([fresh.modelId, fresh.contextWindowSize, fresh.usedPercentage, fresh.inputTokens], ['GPT-6.3-Astra', undefined, 0, undefined]);
});

test('quota only with a ChatGPT sign-in, at least as recent as its token_count', () => {
  const sub = codexObservation({ sessionId: 's', line: lineOf('quota/weekly.txt'), sample: sampleOf('weekly'), catalog: catalog(), now: NOW })!;
  assert.deepEqual([sub.quotaWindows, sub.quotaAsOf, sub.fiveHour, sub.sevenDay],
    [[{ label: 'weekly', usedPercentage: 40, minutes: 10_080, resetsAt: 1797369818 }], Math.floor(Date.parse(sampleOf('weekly').at!) / 1000), undefined, undefined]);
  // A gateway (the fake sends quota headers; a real gateway may too): no quota, a custom route.
  const gateway = codexObservation({ sessionId: 's', line: lineOf('quota/both.txt'), sample: sampleOf('both'), catalog: catalog('gateway'), now: NOW })!;
  assert.deepEqual([gateway.quotaWindows, gateway.nonSubscriptionRoute], [undefined, 'custom']);
  assert.equal(codexObservation({ sessionId: 's', line: lineOf('quota/both.txt'), sample: sampleOf('both'), catalog: catalog('api'), now: NOW })!.quotaWindows, undefined);
  assert.equal(codexObservation({ sessionId: 's', line: lineOf('quota/none.txt'), sample: sampleOf('none'), catalog: catalog(), now: NOW })!.quotaWindows, undefined);
  assert.deepEqual(['subscription', 'api', 'gateway', 'signed-out', 'unknown', undefined].map(route => codexEndpointBilling(route as never)),
    ['subscription', 'api', 'third-party', 'signed-out', 'unknown', 'unknown']);
});

test('the permission mode: Codex\'s presets, its other policies, Plan mode first', () => {
  const mode = (path: string, plan?: boolean) => {
    const screen = parseCodexScreen(text(path));
    const found = codexExecutionMode(screen.statusLine, plan ?? !!screen.hints?.planMode);
    return found && [found.mode, found.label];
  };
  assert.deepEqual(mode('screens/switch-start.txt'), ['default', '请求批准']);
  assert.deepEqual(mode('screens/mode-approve-for-me.txt'), ['auto', '替我批准']);
  assert.deepEqual(mode('screens/mode-full-access.txt'), ['bypassPermissions', '完全访问']);
  assert.deepEqual(mode('screens/mode-read-only.txt'), ['readOnly', '只读']);
  assert.deepEqual(mode('screens/real-start.txt'), ['default', '细分审批'], 'the real account: granular · Workspace');
  assert.deepEqual(mode('screens/plan-mode.txt'), ['plan', '计划']);
  assert.deepEqual(mode('screens/switch-plan-mode.txt'), ['plan', '计划']);
  const line = parseCodexScreen(text('screens/switch-start.txt')).statusLine!;
  assert.deepEqual(codexExecutionMode({ ...line, approval: 'never' })?.mode, 'dontAsk');
  assert.deepEqual(codexExecutionMode({ ...line, permissions: 'Custom permissions' }), { mode: 'other', label: 'Custom permissions · Ask for approval',
    source: 'native-footer', evidence: 'approval-mode=Ask for approval, permissions=Custom permissions' });
  assert.equal(codexExecutionMode({ ...line, approval: 'Approval mode unknown' }), undefined);
  assert.equal(codexExecutionMode(undefined), undefined);
});

const renderCodex = (fields: Partial<SessionSnapshot>) =>
  renderToStaticMarkup(createElement(AgentContext.Provider, { value: 'codex' }, createElement(SessionTelemetryDisplay, fields)));
const tipOf = (html: string, selector: RegExp, name: string) => new RegExp(`${name}="([^"]*)"`).exec(selector.exec(html)![0])?.[1]
  ?.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&');

test('the status row: the ring full at the auto-compact threshold, two bars on hover, each window by its length', t => {
  // At the samples' time: the daily window's share is shown until its reset (by the clock, a day later it is 待更新).
  t.mock.timers.enable({ apis: ['Date'], now: NOW * 1000 });
  const line = codexObservation({ sessionId: 's', line: lineOf('quota/daily.txt'), sample: sampleOf('daily'), catalog: catalog(), now: NOW })!;
  const html = renderCodex({ statusLineManaged: true, statusLine: line, endpointBilling: 'subscription',
    executionMode: codexExecutionMode(lineOf('quota/daily.txt'), false) });
  const context = /<span[^>]*session-context-usage[^>]*>/;
  // 30,120 of the 180,000 where Codex compacts (W 200,000 × 90%), of the 190,000 it reports (95%).
  assert.match(html, /session-context-usage.*?class="context-number">17%</s);
  assert.match(tipOf(html, context, 'data-tip-detail')!, /自动压缩阈值 180,000 tokens，已用 16.7%\n模型窗口 190,000 tokens，已用 15.9%$/);
  // Each window by its length (the primary here is the daily one), its reset; no 5h window is made up.
  assert.match(html, /data-quota-window="1d".*?class="context-number">12.5%</s);
  assert.match(html, /data-quota-window="7d".*?class="context-number">3%</s);
  assert.doesNotMatch(html, /data-quota-window="5h"/);
  assert.equal(tipOf(html, /<span[^>]*data-quota-window="1d"[^>]*>/, 'data-tip'), '1 天订阅额度');
  assert.match(tipOf(html, /<span[^>]*data-quota-window="7d"[^>]*>/, 'data-tip-detail')!, /订阅 7d 窗口已用 3%，剩余 97%。/);
  assert.doesNotMatch(html, /Claude/);
  assert.match(html, /data-execution-mode="default".*?>请求批准</s);
  assert.match(html, /取自 Codex CLI 状态栏的审批方式和权限/);
  // A configured limit is named as such.
  const custom = codexObservation({ sessionId: 's', line: lineOf('quota/daily.txt'), sample: sampleOf('daily'),
    catalog: catalog('subscription', { autoCompactLimit: 100_000, configured: true }) })!;
  assert.match(tipOf(renderCodex({ statusLineManaged: true, statusLine: custom }), context, 'data-tip-detail')!, /model_auto_compact_token_limit = 100000/);
  // A per-pane `-c model_auto_compact_token_limit=...` override takes precedence over catalog/config, still capped at 90% of W.
  const perPane = codexObservation({ sessionId: 's', line: lineOf('quota/daily.txt'), sample: sampleOf('daily'),
    catalog: catalog('subscription', { autoCompactLimit: 150_000, configured: true }), compactLimit: 120_000 })!;
  assert.deepEqual(perPane.compactThreshold, { tokens: 120_000, source: 'override', setting: 'model_auto_compact_token_limit = 120000' });
  const capped = codexObservation({ sessionId: 's', line: lineOf('quota/daily.txt'), sample: sampleOf('daily'),
    catalog: catalog('subscription'), compactLimit: 900_000 })!;
  assert.deepEqual(capped.compactThreshold, { tokens: 180_000, source: 'model' });
});

test('the status row: the weekly window alone, no windows, a gateway', () => {
  const weekly = renderCodex({ statusLineManaged: true, endpointBilling: 'subscription',
    statusLine: codexObservation({ sessionId: 's', line: lineOf('quota/weekly.txt'), sample: sampleOf('weekly'), catalog: catalog() })! });
  assert.deepEqual([...weekly.matchAll(/data-quota-window="([^"]+)"/g)].map(match => match[1]), ['7d']);
  const none = renderCodex({ statusLineManaged: true, endpointBilling: 'subscription',
    statusLine: codexObservation({ sessionId: 's', line: lineOf('quota/none.txt'), sample: sampleOf('none'), catalog: catalog() })! });
  assert.doesNotMatch(none, /data-quota-window/);
  assert.match(none, /额度未上报/);
  const gateway = renderCodex({ statusLineManaged: true, endpointBilling: 'third-party',
    statusLine: codexObservation({ sessionId: 's', line: lineOf('quota/both.txt'), sample: sampleOf('both'), catalog: catalog('gateway') })! });
  assert.doesNotMatch(gateway, /data-quota-window|额度未上报/);
  assert.match(gateway, /data-billing-source="third-party"[^>]*>自定义接口</);
  setLocale('en');
  try {
    const english = renderCodex({ statusLineManaged: true, endpointBilling: 'subscription',
      statusLine: codexObservation({ sessionId: 's', line: lineOf('quota/daily.txt'), sample: sampleOf('daily'), catalog: catalog() })! });
    assert.equal(tipOf(english, /<span[^>]*data-quota-window="1d"[^>]*>/, 'data-tip'), '1-day subscription usage');
    assert.doesNotMatch(english, /Claude/);
  } finally { setLocale('zh-CN'); }
});
