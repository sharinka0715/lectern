import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { autoCompactWindowEstimate, SessionTelemetryDisplay, usageLevel } from '../src/renderer/SessionTelemetryDisplay';
import type { SessionSnapshot } from '../src/shared/types';
import { setLocale } from '../src/shared/i18n';
import { readFileSync } from 'node:fs';
import { AgentContext } from '../src/renderer/agents';
import { agyExecutionMode, agyStatusObservation, decodeAgyStatus } from '../src/agy/status-line';
import type { TipCardData, TipMeter } from '../src/renderer/TipCard';

const statusLine = { sessionId: 'sample', modelId: 'test-model', contextWindowSize: 1000000 };
const contextUsage: NonNullable<SessionSnapshot['contextUsage']> = {
  inputTokens: 1000, cacheReadInputTokens: 27000, cacheCreationInputTokens: 1000,
  totalInputTokens: 29000, outputTokens: 8000, source: 'jsonl-last-request',
  windowTokens: null, usedPercent: null,
};
function render(fields: Partial<SessionSnapshot> & { showCacheTtl?: boolean; showSubscriptionQuota?: boolean }) {
  return renderToStaticMarkup(createElement(SessionTelemetryDisplay, fields));
}
function native(fields: Partial<NonNullable<SessionSnapshot['statusLine']>>) {
  return render({ statusLineManaged: true, statusLine: { ...statusLine, ...fields } });
}

test('historical input shows exact tokens and an unknown capacity without a determinate bar', () => {
  const html = render({ contextUsage });
  assert.match(html, /上下文输入/);
  assert.match(html, />29,000 tokens</);
  assert.match(html, /data-context-input-tokens="29000"/);
  assert.match(html, /新输入 1,000 · 缓存读取 27,000 · 缓存写入 1,000/);
  assert.match(html, /容量未知/);
  assert.doesNotMatch(html, /37,000|8000|8,000|%|<progress/);
});

test('missing telemetry and last-observed native mode are identified', () => {
  const unknown = render({});
  assert.match(unknown, /未知权限模式/);
  assert.match(unknown, /用量未知/);
  assert.doesNotMatch(unknown, /手动|自动|0%|<progress/);
  const observed = render({ executionMode: { mode: 'plan', label: '计划模式', source: 'native-footer', evidence: 'plan mode on' }, executionModeLastObserved: true });
  assert.match(observed, /data-execution-mode="plan"/);
  assert.match(observed, /计划模式（上次）/);
});

test('current native input and window counts are visible with a real progress bar, including zero', () => {
  // Claude Code compacts 33,000 tokens short of its window: the ring is full at 967,000 of 1,000,000.
  const capacity = native({});
  assert.match(capacity, /用量未知/);
  assert.match(capacity, />— \/ 967,000 tokens</);
  assert.doesNotMatch(capacity, /0%|<progress/);
  const zero = native({ usedPercentage: 0, inputTokens: 0 });
  assert.match(zero, /<progress[^>]*value="0"/);
  assert.match(zero, />0 \/ 967,000 tokens</);
  const used = native({ usedPercentage: 3, inputTokens: 28971 });
  assert.match(used, /<progress[^>]*value="2.99/);
  assert.match(used, />3%</);
  assert.match(used, />28,971 \/ 967,000 tokens</);
});

test('derive percentages only from exact matching counters, never token counts from a rounded percentage', () => {
  const exact = native({ inputTokens: 12345 });
  assert.match(exact, /<progress[^>]*value="1.27/);
  assert.match(exact, />1%</);
  // A share under 1% shows as such on the status bar, never as 0%.
  assert.match(native({ inputTokens: 1 }), />&lt;1%</);
  const rounded = native({ usedPercentage: 3 });
  assert.match(rounded, /<progress[^>]*value="3"/);
  assert.match(rounded, />— \/ 967,000 tokens</);
  assert.doesNotMatch(rounded, /30,000/);
});

test('display native expiry without restarting it on poll; never present a duration as time left', () => {
  assert.match(native({ promptCache: { ttl: '1h', expiresAt: 1 } }), /缓存 已到期/);
  assert.match(native({ promptCache: { ttl: '1h', warm: true } }), /缓存 TTL 1h/);
  assert.match(native({ promptCache: { expiresAt: Math.ceil(Date.now() / 1000) + 243 } }), /缓存 <svg[^>]*lucide-clock[^>]*>.*?<\/svg>4:\d\d</);
  assert.match(native({ promptCache: { ttl: '1h', cachingObserved: false } }), /缓存 未观测/);
  const historical = { ...contextUsage, cacheCreationTtl: '5m' as const, timestamp: new Date().toISOString() };
  assert.match(render({ contextUsage: historical }), /缓存 估计<svg[^>]*lucide-clock[^>]*>.*?<\/svg>\d+:\d\d</);
  assert.doesNotMatch(render({ contextUsage: historical }), />[^<]*剩/, "the clock replaces the visible word");
  assert.match(render({ contextUsage: historical, statusLineManaged: true, statusLine: { ...statusLine, promptCache: { warm: false } } }), /缓存 未热/);
  assert.doesNotMatch(render({ contextUsage: historical, showCacheTtl: false }), /data-cache-ttl/);
});

test('only current subscription evidence yields quotas, with independent windows and expired reset handling', () => {
  const line = { ...statusLine, fiveHour: { usedPercentage: 71, resetsAt: Math.ceil(Date.now() / 1000) + 86400 }, sevenDay: { usedPercentage: 100, resetsAt: 1 } };
  const props = { statusLineManaged: true, statusLine: line };
  const html = render(props);
  // Each window is a ring like the context meter: filled share and number are the used part.
  assert.match(html, /data-quota-window="5h"[^>]*>.*?<span>5h<\/span><svg class="context-ring".*?stroke-dasharray="71 100".*?<progress[^>]*value="71".*?>71%</);
  assert.match(html, /窗口已用 71%，剩余 29%/);
  assert.match(html, /data-quota-window="7d"[^>]*>.*?<span>7d<\/span><svg class="context-ring"[^>]*><circle[^>]*stroke-dasharray="2 2"[^>]*><\/circle><\/svg><span class="context-number">待更新</);
  assert.doesNotMatch(native({ sevenDay: { usedPercentage: 0 } }), /data-quota-window="5h"/);
  for (const billing of ['third-party', 'api'] as const) assert.doesNotMatch(render({ ...props, endpointBilling: billing }), /data-quota-window|额度未上报/);
  assert.doesNotMatch(render({ ...props, statusLine: { ...line, nonSubscriptionRoute: 'gateway' } }), /data-quota-window/);
  assert.doesNotMatch(render({ ...props, showSubscriptionQuota: false }), /data-quota-window|data-billing-source/);
  assert.doesNotMatch(render({ ...props, statusLineManaged: false, endpointBilling: 'subscription' }), /data-quota-window/);
  assert.match(render({ endpointBilling: 'subscription' }), /额度未上报/);
});

test('current report and historical input are never combined', () => {
  assert.match(render({ statusLineManaged: true, contextUsage }), /上次输入/);
  const html = render({ statusLineManaged: true, statusLine, contextUsage });
  assert.match(html, /用量未知/);
  assert.doesNotMatch(html, /29,000|<progress/);
});

test('subscription windows show when they refill, and rings turn from green to blue, orange and red as they fill', () => {
  const now = Date.now() / 1000, at = (seconds: number) => Math.ceil(now + seconds);
  const clock = (seconds: number) => { const d = new Date(seconds * 1000); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const soon = at(2 * 3600), later = at(3 * 86400 + 600);
  const html = native({ fiveHour: { usedPercentage: 72, resetsAt: soon }, sevenDay: { usedPercentage: 30, resetsAt: later } });
  // The hover card's text spans lines (data-tip-detail).
  const five = /data-quota-window="5h".*?<\/span><\/span>/s.exec(html)![0], seven = /data-quota-window="7d".*?<\/span><\/span>/s.exec(html)![0];
  // The 5h window counts down; the 7d window shows its weekday and time with the UTC offset (here: this computer's zone).
  assert.match(five, /class="quota-reset"[^>]*>.*?2时[01]分后</);
  assert.match(seven, new RegExp(`class="quota-reset"[^>]*>.*?周[日一二三四五六] ${clock(later)} UTC[^<]*<`));
  const shanghai = renderToStaticMarkup(createElement(SessionTelemetryDisplay, { statusLineManaged: true, timeZone: 'Asia/Shanghai',
    statusLine: { ...statusLine, fiveHour: { usedPercentage: 72, resetsAt: soon }, sevenDay: { usedPercentage: 30, resetsAt: later } } }));
  assert.match(shanghai, /data-quota-window="7d".*?UTC\+8</s);
  assert.match(five, /data-level="warn"/);
  assert.match(seven, /data-level="low"/);
  assert.match(native({ fiveHour: { usedPercentage: 95 } }), /data-level="high"/);
  assert.deepEqual([0, 39.9, 40, 69, 70, 89, 90, 100, undefined].map(usageLevel),
    ['low', 'low', 'mid', 'mid', 'warn', 'warn', 'high', 'high', undefined]);
  // No reported reset: no reset time.
  assert.doesNotMatch(native({ fiveHour: { usedPercentage: 10 } }), /quota-reset/);
  // The permission mode carries its icon.
  assert.match(render({ executionMode: { mode: 'auto', label: '自动', source: 'native-footer', evidence: 'auto mode on' } }), /data-execution-mode="auto"[^>]*><svg[^>]*lucide-zap/);
});

test('each quota hover card says how recent its figures are, in the chosen zone and both languages', () => {
  const now = Date.now() / 1000;
  const detail = (html: string, label: string) => {
    const tag = new RegExp(`<span[^>]*data-quota-window="${label}"[^>]*>`).exec(html)![0];
    return /data-tip-detail="([^"]*)"/.exec(tag)![1].replace(/&#x27;/g, "'");
  };
  const windows = { fiveHour: { usedPercentage: 40, resetsAt: Math.ceil(now) + 3600 }, sevenDay: { usedPercentage: 60, resetsAt: Math.ceil(now) + 3 * 86400 } };
  const shown = (asOf: number | undefined, timeZone?: string) => renderToStaticMarkup(createElement(SessionTelemetryDisplay,
    { statusLineManaged: true, timeZone, statusLine: { ...statusLine, ...windows, ...(asOf !== undefined && { quotaAsOf: asOf }) } }));
  // Earlier today in UTC (or yesterday right after midnight): the time, then the offset; both windows share it.
  const recent = Math.floor(now) - 60;
  const html = shown(recent, 'UTC');
  const clock = new Date(recent * 1000).toISOString().slice(11, 16);
  for (const label of ['5h', '7d']) {
    // The as-of line ends the text: the help that followed it is gone.
    assert.match(detail(html, label), new RegExp(`\\n截至 (昨天 )?${clock} UTC±0。$`));
    assert.match(html, new RegExp(`data-quota-window="${label}" data-quota-as-of="${recent}"`));
  }
  // Two days ago in Shanghai: the date (including year when crossing New Year).
  const older = Math.floor(now) - 2 * 86400;
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const parts = fmt.formatToParts(older * 1000), nowYear = fmt.formatToParts(now * 1000).find(part => part.type === 'year')!.value;
  const get = (type: string) => parts.find(part => part.type === type)!.value;
  const yearPrefix = get('year') !== nowYear ? `${get('year')}/` : '';
  assert.match(detail(shown(older, 'Asia/Shanghai'), '7d'), new RegExp(`截至 ${yearPrefix}${get('month')}/${get('day')} ${get('hour')}:${get('minute')} UTC\\+8。`));
  // Not known: said so, never the time of the read.
  const unknown = detail(shown(undefined), '5h');
  assert.match(unknown, /截至时间未知：打开这个对话之前就已有。/);
  assert.doesNotMatch(unknown, /截至 /);
  assert.match(shown(undefined), /data-quota-as-of=""/);
  // The reset passed: still dated.
  assert.match(detail(native({ fiveHour: { usedPercentage: 90, resetsAt: 1 }, quotaAsOf: recent }), '5h'), /上报的重置时间已过[^]*\n截至 /);
  setLocale('en');
  try {
    const english = shown(recent, 'UTC');
    assert.match(detail(english, '5h'), new RegExp(`\\nAs of (yesterday )?${clock} UTC±0\\.$`));
    assert.match(detail(shown(undefined), '7d'), /As of: unknown, from before this conversation was opened\./);
  } finally { setLocale('zh-CN'); }
});

test('the ring is full where Claude Code compacts: its auto-compact window less 33,000, the model window apart', () => {
  const tag = (html: string) => /<span[^>]*session-context-usage[^>]*>/.exec(html)![0];
  const detail = (html: string) => /data-tip-detail="([^"]*)"/.exec(tag(html))![1];
  // 2.1.336+: 300,562 of a 1M window is 30%; the native 75% is of a ~400K auto-compact window, which compacts at 367,000.
  const autoCompact = native({ usedPercentage: 75, inputTokens: 300562 });
  assert.match(autoCompact, /stroke-dasharray="81.8/);
  assert.match(autoCompact, /<progress[^>]*aria-label="自动压缩阈值已用比例"[^>]*value="81.8/);
  assert.match(autoCompact, /class="context-number">82%</);
  assert.equal(detail(autoCompact), [
    '来源：Claude Code 状态栏', '本次上下文输入 300,562 tokens（含缓存）',
    '自动压缩阈值约 367,000 tokens，已用 81.9%', '模型窗口 1,000,000 tokens，已用 30.1%',
  ].join('\n'));
  assert.doesNotMatch(detail(autoCompact), /窗口容量|窗口已用|圆环/);
  // The share of the model window (before 2.1.336, or a window the size of the model's): it compacts at 967,000.
  const modelWindow = native({ usedPercentage: 30, inputTokens: 300562 });
  assert.match(detail(modelWindow), /本次上下文输入 300,562 tokens（含缓存）\n自动压缩阈值 967,000 tokens，已用 31.1%\n模型窗口 1,000,000 tokens，已用 30.1%$/);
  assert.match(modelWindow, /aria-label="自动压缩阈值已用比例"/);
  assert.match(modelWindow, /class="context-number">31%</);
  // Too coarse for a round window: the share's own, about.
  assert.match(detail(native({ usedPercentage: 8, inputTokens: 16000 })), /自动压缩阈值约 167,000 tokens，已用 9.6%\n模型窗口 1,000,000 tokens，已用 1.6%/);
  // Over the threshold for a moment (it compacts before the next request): the ring stays full, the number 100%.
  const over = native({ usedPercentage: 100, inputTokens: 400000 });
  assert.match(detail(over), /自动压缩阈值约 367,000 tokens，已用 100%/);
  assert.match(over, /stroke-dasharray="100 100"/);
  assert.match(over, /class="context-number">100%</);
  setLocale('en');
  try {
    assert.match(detail(native({ usedPercentage: 75, inputTokens: 300562 })),
      /Auto-compact threshold: about 367,000 tokens, 81.9% used\nModel window: 1,000,000 tokens, 30.1% used$/);
  } finally { setLocale('zh-CN'); }
});

test('the auto-compact window is the roundest size that rounds to the reported share', () => {
  assert.equal(autoCompactWindowEstimate(300562, 75, 1e6), 400000);
  assert.equal(autoCompactWindowEstimate(150000, 75, 1e6), 200000);
  assert.equal(autoCompactWindowEstimate(99000, 20, 1e6), 500000);
  // An unround window still lands within the rounding range.
  const odd = autoCompactWindowEstimate(250000, 75, 1e6)!;
  assert.ok(odd > 250000 * 100 / 75.5 && odd <= 250000 * 100 / 74.5, String(odd));
  for (const [tokens, percent] of [[5000, 9], [400000, 100], [0, 50]]) assert.equal(autoCompactWindowEstimate(tokens, percent, 1e6), undefined);
  // Never the model window itself or more, even when the share would round there.
  assert.ok(autoCompactWindowEstimate(750000, 75, 1e6)! < 1e6);
  assert.equal(autoCompactWindowEstimate(750000, 75, 990000), undefined);
});

/** An Antigravity CLI conversation's status bar. */
function renderAgy(fields: Partial<SessionSnapshot> & { showCacheTtl?: boolean }) {
  return renderToStaticMarkup(createElement(AgentContext.Provider, { value: 'agy' }, createElement(SessionTelemetryDisplay, fields)));
}
/** A real signed-in Antigravity CLI sample (tests/fixtures/agy), its reset times moved to after now, on `modelName`. */
function agySample(name: string, modelName?: string) {
  const data = JSON.parse(readFileSync(new URL(`./fixtures/agy/${name}`, import.meta.url), 'utf8'));
  for (const bucket of Object.values(data.quota) as { reset_in_seconds?: number; reset_time?: string }[]) {
    if (bucket.reset_in_seconds! > 0) bucket.reset_time = new Date(Date.now() + bucket.reset_in_seconds! * 1000).toISOString();
  }
  const sample = Buffer.from(JSON.stringify({ ...data, conversation_id: '79b8729e-f219-4232-a8e5-a19147b248c5' })).toString('base64');
  const status = decodeAgyStatus(`${'0'.repeat(32)},4242,${sample}`)!;
  return agyStatusObservation({ ...status, ...(modelName && { modelName, modelId: modelName }) })!;
}
const attribute = (html: string, selector: RegExp, name: string) => new RegExp(`${name}="([^"]*)"`).exec(selector.exec(html)![0])![1];

test('Antigravity CLI shares show whole on the status bar and exact on hover; Claude Code keeps its figures', () => {
  // 14,295 tokens on Gemini 4 Neon, which agy compacts at 512,000 (2.79%); of its 1,048,576-token window agy says 1.3632774353027344%.
  const line = agySample('subscription-status.json');
  assert.deepEqual(line.compactThreshold, { tokens: 512000, source: 'model' });
  const html = renderAgy({ statusLineManaged: true, statusLine: line });
  const context = /<span[^>]*session-context-usage[^>]*>/;
  assert.match(html, /session-context-usage.*?class="context-number">3%</s);
  assert.equal(attribute(html, context, 'data-tip'), '上下文：2.79%');
  assert.match(attribute(html, context, 'data-tip-detail'), /\n自动压缩阈值 512,000 tokens，已用 2.79%\n模型窗口 1,048,576 tokens，已用 1.36%$/);
  // The 5h and 7d windows: 0.10105% and 9.5915% used.
  const five = /<span[^>]*data-quota-window="5h"[^>]*>/, seven = /<span[^>]*data-quota-window="7d"[^>]*>/;
  assert.match(html, /data-quota-window="5h".*?class="context-number">0%</s);
  assert.match(html, /data-quota-window="7d".*?class="context-number">10%</s);
  assert.match(attribute(html, five, 'data-tip-detail'), /订阅 5h 窗口已用 0.1%，剩余 99.9%。/);
  assert.match(attribute(html, seven, 'data-tip-detail'), /订阅 7d 窗口已用 9.59%，剩余 90.41%。/);
  // The ring keeps the exact share; its colour follows the number shown (69.6% shows 70%: orange).
  assert.match(html, /data-quota-window="7d".*?stroke-dasharray="9.59/s);
  const level = renderAgy({ statusLineManaged: true, statusLine: { ...line, sevenDay: { usedPercentage: 69.6 }, inputTokens: 202752 } });
  assert.match(level, /data-quota-window="7d".*?data-level="warn".*?>70%</s);
  assert.match(level, /session-context-usage.*?data-level="mid".*?>40%</s);
  // A model agy has no value of its own for: 256,000, also without one in the snapshot. Its window share is of agy's
  // count, never taking agy's used_percentage for Claude Code's auto-compact window.
  const apart = renderAgy({ statusLineManaged: true, statusLine: { ...statusLine, usedPercentage: 30.4, inputTokens: 200000 } });
  assert.match(attribute(apart, context, 'data-tip-detail'), /自动压缩阈值 256,000 tokens，已用 78.13%\n模型窗口 1,000,000 tokens，已用 20%$/);
  assert.doesNotMatch(apart, /约/);
  // Claude Code: 304,000 of the 967,000 where it compacts.
  const claude = native({ usedPercentage: 30.4, inputTokens: 304000, fiveHour: { usedPercentage: 71.3 } });
  assert.match(claude, /session-context-usage.*?>31%</s);
  assert.match(claude, /data-quota-window="5h".*?>71.3%</s);
});

test('Antigravity CLI 1.5.30: its used_percentage is of where it compacts; the window\'s share comes from its count', () => {
  // agy 1.5.30 signed in with Application Default Credentials (the sandbox), after one reply: 12,950 tokens on Gemini 4
  // Carbon, used_percentage 2.529296875 (of the 512,000 it compacts at; 1.5.29 gave 1.34…, of its 1,048,576 window).
  const sample = Buffer.from(JSON.stringify({ conversation_id: '79b8729e-f219-4232-a8e5-a19147b248c5', agent_state: 'idle', version: '1.5.30',
    model: { id: 'gemini-4-carbon-medium', display_name: 'Gemini 4 Carbon (Medium)', effort: 'medium' },
    context_window: { total_input_tokens: 12950, context_window_size: 1048576, used_percentage: 2.529296875 } })).toString('base64');
  const line = agyStatusObservation(decodeAgyStatus(`${'0'.repeat(32)},4242,${sample}`)!)!;
  const html = renderAgy({ statusLineManaged: true, statusLine: line });
  const context = /<span[^>]*session-context-usage[^>]*>/;
  assert.match(attribute(html, context, 'data-tip-detail'), /\n自动压缩阈值 512,000 tokens，已用 2.53%\n模型窗口 1,048,576 tokens，已用 1.24%$/);

  // agy 1.6.0 renamed "Gemini 4 Neon" -> "Gemini Neon" and also supports dynamically deriving unseen models' thresholds.
  const neon160 = Buffer.from(JSON.stringify({ conversation_id: '79b8729e-f219-4232-a8e5-a19147b248c5', agent_state: 'working', version: '1.6.0',
    model: { id: 'Gemini Neon (XHigh)', display_name: 'Gemini Neon (XHigh)', effort: 'xhigh' },
    context_window: { total_input_tokens: 479842, context_window_size: 1048576, used_percentage: 479842 * 100 / 512000 } })).toString('base64');
  const neonHtml = renderAgy({ statusLineManaged: true, statusLine: agyStatusObservation(decodeAgyStatus(`${'0'.repeat(32)},4242,${neon160}`)!)! });
  assert.match(attribute(neonHtml, context, 'data-tip-detail'), /\n自动压缩阈值 512,000 tokens，已用 93.72%\n模型窗口 1,048,576 tokens，已用 45.76%$/);
  assert.doesNotMatch(neonHtml, /约/);
});

test('an Antigravity subscription shows the current model\'s quota group, and both groups on hover', () => {
  const detail = (html: string, label: string) => attribute(html, new RegExp(`<span[^>]*data-quota-window="${label}"[^>]*>`), 'data-tip-detail');
  const gemini = renderAgy({ statusLineManaged: true, statusLine: agySample('subscription-status.json', 'Gemini 4 Neon (XHigh)') });
  assert.match(gemini, /data-quota-window="7d"[^>]*data-quota-group="gemini".*?>10%</s);
  // Both groups, named, each with its share and reset; an unused 5h window of the other group has no reset time.
  assert.match(detail(gemini, '5h'), /^Gemini 模型（当前模型）：\n订阅 5h 窗口已用 0.1%，剩余 99.9%。\n.*刷新（还有 4时5\d分）。\nClaude 和 GPT 模型：\n订阅 5h 窗口已用 0%，剩余 100%。\n重置时间未上报。\n截至/s);
  assert.match(detail(gemini, '7d'), /^Gemini 模型（当前模型）：\n订阅 7d 窗口已用 9.59%，剩余 90.41%。\n.*刷新.*\nClaude 和 GPT 模型：\n订阅 7d 窗口已用 1.4%，剩余 98.6%。\n.*刷新/s);
  assert.match(detail(gemini, '7d'), /\n截至[^\n]*$/, 'the as-of line ends the text, no help below it');
  assert.doesNotMatch(gemini, /Claude Code|Claude 订阅/);
  // A Claude model: the other group on the bar (and the 5h window there has no reset), the marker moves.
  const claude = renderAgy({ statusLineManaged: true, statusLine: agySample('subscription-status.json', 'Claude Sonnet 5.5 (Low)') });
  assert.match(claude, /data-quota-window="5h"[^>]*data-quota-group="3p".*?>0%<\/span><\/span>/s);
  assert.match(claude, /data-quota-window="7d"[^>]*data-quota-group="3p".*?>1%</s);
  assert.match(detail(claude, '7d'), /^Gemini 模型：\n.*\nClaude 和 GPT 模型（当前模型）：\n订阅 7d 窗口已用 1.4%/s);
  // Orchestrator counts in the Gemini group.
  const orchestrator = renderAgy({ statusLineManaged: true, statusLine: agySample('subscription-status-orchestrator.json') });
  assert.match(orchestrator, /data-quota-window="5h"[^>]*data-quota-group="gemini".*?>21%</s);
  assert.match(detail(orchestrator, '5h'), /^Gemini 模型（当前模型）：\n订阅 5h 窗口已用 20.88%/);
  // A reset that passed in one group: said so there.
  const line = agySample('subscription-status.json');
  const passed = { ...line, agyQuota: { ...line.agyQuota!, groups: { ...line.agyQuota!.groups, '3p': { ...line.agyQuota!.groups['3p'], sevenDay: { usedPercentage: 50, resetsAt: 1 } } } } };
  assert.match(detail(renderAgy({ statusLineManaged: true, statusLine: passed }), '7d'), /Claude 和 GPT 模型：\n上报的重置时间已过/);
  setLocale('en');
  try {
    const english = renderAgy({ statusLineManaged: true, statusLine: agySample('subscription-status.json', 'Claude Opus 5.5 (High)') });
    assert.match(detail(english, '7d'), /^Gemini models:\n.*\nClaude and GPT models \(current model\):\nSubscription 7d window: 1.4% used, 98.6% left\./s);
    assert.match(detail(english, '7d'), /\nAs of[^\n]*$/);
  } finally { setLocale('zh-CN'); }
});

test('an Antigravity conversation has no prompt cache item, and its permission modes read as Claude Code\'s', () => {
  const line = agySample('subscription-status.json');
  assert.doesNotMatch(renderAgy({ statusLineManaged: true, statusLine: line, showCacheTtl: true }), /telemetry-cache|data-cache-ttl/);
  assert.match(render({ statusLineManaged: true, statusLine: line, showCacheTtl: true }), /data-cache-ttl/);
  const status = decodeAgyStatus(`${'0'.repeat(32)},4242,${Buffer.from(JSON.stringify({ agent_state: 'idle', cycle_mode: 'auto' })).toString('base64')}`);
  const mode = (cycle: string | undefined, bypass?: boolean) => renderAgy({ executionMode: agyExecutionMode({ ...status!, mode: cycle }, bypass, { composer: { bare: true } }) });
  assert.match(mode('auto'), /data-execution-mode="auto"[^>]*data-tip="权限模式：自动"[^>]*><svg[^>]*lucide-zap[^>]*>.*?<\/svg>自动</s);
  assert.match(mode('accept-edits'), /data-execution-mode="acceptEdits".*?>自动接受编辑</s);
  assert.match(mode('plan'), /data-execution-mode="plan".*?>计划</s);
  assert.match(mode(undefined), /data-execution-mode="default".*?>手动</s);
  const bypass = mode('auto', true);
  assert.match(bypass, /data-execution-mode="bypassPermissions".*?>完全放行</s);
  assert.match(bypass, /系统禁止清单上的命令仍会被拦下/);
  assert.doesNotMatch(bypass, /2 分钟/);
  assert.match(mode('turbo'), /data-execution-mode="other"[^>]*data-tip-detail="Lectern 不认识 Antigravity CLI 报告的这个模式[^>]*><svg[^>]*lucide-circle-help[^>]*>.*?<\/svg>turbo</s);
});

/** The structured hover card (TipCard.tsx) an element carries in `data-tip-card`. */
function cardOf(html: string, selector: RegExp): TipCardData {
  const raw = new RegExp('data-tip-card="([^"]*)"').exec(selector.exec(html)![0])![1];
  return JSON.parse(raw.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
}
const meters = (card: TipCardData) => card.sections.flatMap(section => section.items).filter((item): item is TipMeter => item.kind === 'meter');
const facts = (card: TipCardData) => Object.fromEntries(card.sections.flatMap(section => section.items)
  .flatMap(item => item.kind === 'fact' ? [[item.label, item.value]] : []));

test('the context card puts each window over its own bar, coloured by its share, with the input and help apart', () => {
  const context = /<span[^>]*session-context-usage[^>]*>/;
  // Two bars: up to where the CLI compacts (the ring's share, 2.1.336+: about 400K less 33,000), and the model window.
  const two = cardOf(native({ usedPercentage: 75, inputTokens: 300562 }), context);
  assert.deepEqual([two.title, two.value, two.level, two.subtitle], ['上下文', '81.9%', 'warn', '来源：Claude Code 状态栏']);
  assert.deepEqual(meters(two).map(({ label, detail, value, level }) => [label, detail, value, level]),
    [['自动压缩阈值', '约 367,000 tokens', '81.9%', 'warn'], ['模型窗口', '1,000,000 tokens', '30.1%', 'low']]);
  assert.equal(meters(two)[1].percent!.toFixed(4), '30.0562');
  assert.deepEqual(facts(two), { '本次输入（含缓存）': '300,562 tokens' });
  // No explanation or colour scale under the bars and facts.
  assert.equal(two.notes, undefined);
  // A share of the model window: Claude Code compacts 33,000 short of it.
  const one = cardOf(native({ usedPercentage: 30, inputTokens: 300562 }), context);
  assert.deepEqual(meters(one).map(({ label, detail, value, level }) => [label, detail, value, level]),
    [['自动压缩阈值', '967,000 tokens', '31.1%', 'low'], ['模型窗口', '1,000,000 tokens', '30.1%', 'low']]);
  // Too coarse for a round window: about the share's own.
  assert.equal(meters(cardOf(native({ usedPercentage: 8, inputTokens: 16000 }), context))[0].detail, '约 167,000 tokens');
  // Each bar takes the colour of the whole share the status bar shows, as the title does (89.6% shows 90%: red).
  const edge = cardOf(native({ usedPercentage: 60, inputTokens: 60000, contextWindowSize: 1000000 }), context);
  assert.deepEqual([edge.value, edge.level, meters(edge)[0].level], ['89.6%', 'high', 'high']);
  // Not reported yet: no bars, and no share of either said.
  const none = cardOf(native({}), context);
  assert.deepEqual(meters(none).map(meter => [meter.percent, meter.value]), [[undefined, '用量未知'], [undefined, '未知']]);
  assert.match(attribute(native({}), context, 'data-tip-detail'), /\n自动压缩阈值 967,000 tokens，已用 —\n模型窗口 1,000,000 tokens，已用 —$/);
  // Only a rounded share (of a window, not of the threshold): the threshold's own share stays unknown.
  assert.match(attribute(native({ usedPercentage: 3 }), context, 'data-tip-detail'), /自动压缩阈值 967,000 tokens，已用 —/);
  // Antigravity CLI started with AGY_CLI_AUTO_COMPACT_OVERRIDE: its value, said to be custom.
  const custom = { ...statusLine, inputTokens: 150000, usedPercentage: 15, compactThreshold: { tokens: 300000, source: 'override' as const, override: '300K' } };
  const agyCard = cardOf(renderAgy({ statusLineManaged: true, statusLine: custom }), context);
  assert.deepEqual(meters(agyCard).map(({ label, detail, value }) => [label, detail, value]),
    [['自动压缩阈值', '300,000 tokens · 自定义', '50%'], ['模型窗口', '1,000,000 tokens', '15%']]);
  assert.match(attribute(renderAgy({ statusLineManaged: true, statusLine: custom }), context, 'data-tip-detail'),
    /\n自动压缩阈值 300,000 tokens（AGY_CLI_AUTO_COMPACT_OVERRIDE=300K），已用 50%\n/);
  // The last completed request: its input broken down, the capacity unknown.
  const history = cardOf(render({ contextUsage }), context);
  assert.deepEqual([history.title, history.value], ['上下文输入', '29,000 tokens']);
  assert.deepEqual(facts(history), { '最近一次已完成请求的输入': '29,000 tokens', '新输入': '1,000', '缓存读取': '27,000', '缓存写入': '1,000', '窗口容量': '未知' });
});

test('a quota card shows its window over a bar, when it resets, how long until then and what is left', () => {
  const now = Date.now() / 1000, recent = Math.floor(now) - 60;
  const five = /<span[^>]*data-quota-window="5h"[^>]*>/, seven = /<span[^>]*data-quota-window="7d"[^>]*>/;
  const html = renderToStaticMarkup(createElement(SessionTelemetryDisplay, { statusLineManaged: true, timeZone: 'UTC', statusLine: { ...statusLine,
    quotaAsOf: recent, fiveHour: { usedPercentage: 71, resetsAt: Math.ceil(now) + 2 * 3600 + 600 }, sevenDay: { usedPercentage: 46 } } }));
  const card = cardOf(html, five), clock = new Date(recent * 1000).toISOString().slice(11, 16);
  assert.deepEqual([card.title, card.value, card.level], ['5 小时订阅额度', '71%', 'warn']);
  // How recent, and the zone every time on the card is in.
  assert.match(card.subtitle!, new RegExp(`^截至 (昨天 )?${clock} · UTC±0$`));
  const [meter] = meters(card);
  assert.deepEqual([meter.label, meter.percent, meter.level, meter.name], ['', 71, 'warn', '订阅 5h 窗口已用比例']);
  assert.equal(meter.foot!.length, 1);
  // The reset is 2h10m away: after 21:50 UTC it falls on the next day, which the card names.
  assert.match(meter.foot![0].text, /^(明天 )?\d\d:\d\d 刷新$/);
  assert.match(meter.foot![0].muted!, /^还有 2时1\d分$/);
  assert.equal(meter.foot![0].end, '剩余 29%');
  // Nothing below the bar and its line: no notes, no colour scale.
  assert.equal(card.notes, undefined);
  // No reset reported; figures from before the conversation was opened.
  const unknown = cardOf(native({ sevenDay: { usedPercentage: 46 } }), seven);
  assert.deepEqual(meters(unknown)[0].foot, [{ icon: 'reset', end: '剩余 54%', text: '重置时间未上报' }]);
  assert.match(unknown.subtitle!, /^截至时间未知 · 本机时区，UTC[+−±]\d+(:\d\d)?$/);
  assert.equal(unknown.notes, undefined);
  // The reset passed: pending, no bar, and why.
  const passed = cardOf(native({ fiveHour: { usedPercentage: 90, resetsAt: 1 } }), five);
  assert.deepEqual([passed.value, passed.level], ['待更新', undefined]);
  assert.deepEqual(passed.sections[0].items, [{ kind: 'meter', label: '', name: '订阅 5h 窗口已用比例', value: '待更新' },
    { kind: 'text', text: '上报的重置时间已过，等待新的状态栏数据。', tone: 'warn' }]);
  setLocale('en');
  try {
    const english = cardOf(renderToStaticMarkup(createElement(SessionTelemetryDisplay, { statusLineManaged: true, timeZone: 'UTC',
      statusLine: { ...statusLine, fiveHour: { usedPercentage: 71, resetsAt: Math.ceil(now) + 2 * 3600 + 600 } } })), five);
    assert.equal(english.title, '5-hour subscription usage');
    assert.match(meters(english)[0].foot![0].text, /^Resets (tomorrow )?\d\d:\d\d$/);
    assert.equal(meters(english)[0].foot![0].end, '29% left');
    assert.equal(english.subtitle, 'As of: unknown · UTC±0');
  } finally { setLocale('zh-CN'); }
});

test('an Antigravity quota card gives each group its own bar, marks the current one and keeps the exact shares', () => {
  const five = /<span[^>]*data-quota-window="5h"[^>]*>/, seven = /<span[^>]*data-quota-window="7d"[^>]*>/;
  const gemini = renderAgy({ statusLineManaged: true, statusLine: agySample('subscription-status.json', 'Gemini 4 Neon (XHigh)') });
  const card = cardOf(gemini, seven);
  // The groups say their own shares, so the title row has none.
  assert.deepEqual([card.title, card.value], ['7 天订阅额度', undefined]);
  assert.deepEqual(card.sections.map(section => meters({ ...card, sections: [section] }).map(({ label, badge, value, level }) => [label, badge, value, level])),
    [[['Gemini 模型', '当前模型', '9.59%', 'low']], [['Claude 和 GPT 模型', undefined, '1.4%', 'low']]]);
  assert.equal(card.notes, undefined);
  // An unused 5h window of the other group has no reset time; its share is still there.
  const other = meters(cardOf(gemini, five))[1];
  assert.deepEqual([other.label, other.value, other.foot], ['Claude 和 GPT 模型', '0%', [{ icon: 'reset', end: '剩余 100%', text: '重置时间未上报' }]]);
  assert.match(meters(cardOf(gemini, five))[0].foot![0].muted!, /^还有 4时5\d分$/);
  // A Claude model: the badge moves.
  const claude = cardOf(renderAgy({ statusLineManaged: true, statusLine: agySample('subscription-status.json', 'Claude Sonnet 5.5 (Low)') }), seven);
  assert.deepEqual(meters(claude).map(meter => meter.badge), [undefined, '当前模型']);
  // High usage: the colour follows the whole share the status bar shows (89.6% shows 90%: red).
  const line = agySample('subscription-status.json');
  const high = { ...line, agyQuota: { ...line.agyQuota!, groups: { ...line.agyQuota!.groups,
    '3p': { fiveHour: { usedPercentage: 89.6 }, sevenDay: { usedPercentage: 97.81, resetsAt: 1 } } } } };
  const busy = renderAgy({ statusLineManaged: true, statusLine: high });
  assert.deepEqual(meters(cardOf(busy, five)).map(meter => [meter.value, meter.level]), [['0.1%', 'low'], ['89.6%', 'high']]);
  // A reset that passed in one group: said so in that group.
  assert.deepEqual(cardOf(busy, seven).sections[1].items[1], { kind: 'text', text: '上报的重置时间已过，等待新的状态栏数据。', tone: 'warn' });
  // The context card keeps the exact shares (of Gemini 4 Neon's 512,000 and of agy's own window) and names Antigravity CLI.
  const context = cardOf(gemini, /<span[^>]*session-context-usage[^>]*>/);
  assert.deepEqual([context.value, context.subtitle], ['2.79%', '来源：Antigravity CLI 状态栏']);
  assert.deepEqual(meters(context).map(meter => meter.value), ['2.79%', '1.36%']);
  assert.doesNotMatch(JSON.stringify([context, cardOf(gemini, /<span[^>]*session-execution-mode[^>]*>/)]), /Claude/);
  setLocale('en');
  try {
    const english = cardOf(renderAgy({ statusLineManaged: true, statusLine: agySample('subscription-status.json', 'Claude Opus 5.5 (High)') }), seven);
    assert.deepEqual(meters(english).map(meter => [meter.label, meter.badge]), [['Gemini models', undefined], ['Claude and GPT models', 'current model']]);
  } finally { setLocale('zh-CN'); }
});

test('the cache card drains a bar over the prefix lifetime; mode and billing cards set their sentences apart', () => {
  const now = Math.ceil(Date.now() / 1000), cache = /<span[^>]*telemetry-cache[^>]*>/;
  // Five minutes of an hour left: nearly run out, red.
  const live = cardOf(native({ promptCache: { ttl: '1h', expiresAt: now + 300, warm: true } }), cache);
  assert.deepEqual([live.title, live.level], ['提示缓存', 'high']);
  assert.match(live.value!, /^[45]:\d\d$/);
  const [meter] = meters(live);
  assert.ok(meter.percent! > 8 && meter.percent! < 8.4, String(meter.percent));
  assert.match(meter.foot![0].text, /^(明天 )?\d\d:\d\d UTC[+−±]\d+(:\d\d)? 到期$/);
  assert.deepEqual(facts(live), { '前缀有效期': '1h' });
  assert.match(live.notes![0], /^来源：Claude Code 状态栏；前缀有效期 1h。/);
  // Estimated from the transcript: said on the title row, as on the status bar.
  const estimated = cardOf(render({ contextUsage: { ...contextUsage, cacheCreationTtl: '5m', timestamp: new Date().toISOString() } }), cache);
  assert.match(estimated.value!, /^估计 [45]:\d\d$/);
  assert.equal(meters(estimated)[0].level, 'low');
  // Expired or not observed: no bar.
  assert.deepEqual([cardOf(native({ promptCache: { ttl: '1h', expiresAt: 1 } }), cache).value, meters(cardOf(native({ promptCache: { ttl: '1h', expiresAt: 1 } }), cache))], ['已到期', []]);
  // The permission mode: what it means, where it was read, how to switch.
  const mode = cardOf(render({ executionMode: { mode: 'auto', label: '自动', source: 'native-footer', evidence: 'auto mode on' }, executionModeLastObserved: true }),
    /<span[^>]*session-execution-mode[^>]*>/);
  assert.deepEqual([mode.title, mode.value], ['权限模式', '自动（上次）']);
  assert.deepEqual(mode.sections[0].items.map(item => item.kind === 'text' && [item.icon, item.text.slice(0, 8)]),
    [[undefined, 'Claude 自'], ['info', '这是最近一次在终'], ['key', '需要切换时，在原']]);
  const billing = cardOf(render({ endpointBilling: 'subscription' }), /<span[^>]*telemetry-billing[^>]*>/);
  assert.deepEqual([billing.title, billing.value], ['付费来源', '订阅']);
});

test('a quota card counts down to a reset in days, hours or minutes, never as a clock', () => {
  const now = Math.ceil(Date.now() / 1000), five = /<span[^>]*data-quota-window="5h"[^>]*>/;
  const left = (seconds: number) => meters(cardOf(native({ fiveHour: { usedPercentage: 50, resetsAt: now + seconds } }), five))[0].foot![0].muted;
  assert.match(left(47 * 60)!, /^还有 4[78]分$/);
  assert.match(left(2 * 3600 + 600)!, /^还有 2时1\d分$/);
  assert.match(left(3 * 86400 + 3600)!, /^还有 3天[01]时$/);
});
