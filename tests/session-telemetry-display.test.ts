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
  const capacity = native({});
  assert.match(capacity, /用量未知/);
  assert.match(capacity, />— \/ 1,000,000 tokens</);
  assert.doesNotMatch(capacity, /0%|<progress/);
  const zero = native({ usedPercentage: 0, inputTokens: 0 });
  assert.match(zero, /<progress[^>]*value="0"/);
  assert.match(zero, />0 \/ 1,000,000 tokens</);
  const used = native({ usedPercentage: 3, inputTokens: 28971 });
  assert.match(used, /<progress[^>]*value="3"/);
  assert.match(used, />3%</);
  assert.match(used, />28,971 \/ 1,000,000 tokens</);
});

test('derive percentages only from exact matching counters, never token counts from a rounded percentage', () => {
  const exact = native({ inputTokens: 12345 });
  assert.match(exact, /<progress[^>]*value="1.2345/);
  assert.match(exact, />1.2%</);
  assert.match(native({ inputTokens: 1 }), /&lt;0.1%/);
  const rounded = native({ usedPercentage: 3 });
  assert.match(rounded, /<progress[^>]*value="3"/);
  assert.match(rounded, />— \/ 1,000,000 tokens</);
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
  // The 5h window counts down; the 7d window shows its weekday and time with the GMT offset (here: this computer's zone).
  assert.match(five, /class="quota-reset"[^>]*>.*?2时[01]分后</);
  assert.match(seven, new RegExp(`class="quota-reset"[^>]*>.*?周[日一二三四五六] ${clock(later)} GMT[^<]*<`));
  const shanghai = renderToStaticMarkup(createElement(SessionTelemetryDisplay, { statusLineManaged: true, timeZone: 'Asia/Shanghai',
    statusLine: { ...statusLine, fiveHour: { usedPercentage: 72, resetsAt: soon }, sevenDay: { usedPercentage: 30, resetsAt: later } } }));
  assert.match(shanghai, /data-quota-window="7d".*?GMT\+8</s);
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
    assert.match(detail(html, label), new RegExp(`\\n截至 (昨天 )?${clock} GMT\\+0。\\n这是该对话最近一次模型请求时的用量：Claude Code 只在发出请求时更新`));
    assert.match(html, new RegExp(`data-quota-window="${label}" data-quota-as-of="${recent}"`));
  }
  // Two days ago in Shanghai: the date.
  const older = Math.floor(now) - 2 * 86400;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(older * 1000);
  const get = (type: string) => parts.find(part => part.type === type)!.value;
  assert.match(detail(shown(older, 'Asia/Shanghai'), '7d'), new RegExp(`截至 ${get('month')}/${get('day')} ${get('hour')}:${get('minute')} GMT\\+8。`));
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
    assert.match(detail(english, '5h'), new RegExp(`\\nAs of (yesterday )?${clock} GMT\\+0\\.\\nThis is the usage as of this conversation's latest model request`));
    assert.match(detail(shown(undefined), '7d'), /As of: unknown, from before this conversation was opened\./);
  } finally { setLocale('zh-CN'); }
});

test('a share of the auto-compact window (2.1.336+) is told apart from the model window in the hover card', () => {
  const tag = (html: string) => /<span[^>]*session-context-usage[^>]*>/.exec(html)![0];
  const detail = (html: string) => /data-tip-detail="([^"]*)"/.exec(tag(html))![1];
  // 300,562 of a 1M window is 30%; the native 75% is of a ~400K auto-compact window. The ring keeps the native share.
  const autoCompact = native({ usedPercentage: 75, inputTokens: 300562 });
  assert.match(autoCompact, /stroke-dasharray="75 100"/);
  assert.match(autoCompact, /<progress[^>]*aria-label="自动压缩窗口已用比例"[^>]*value="75"/);
  assert.match(autoCompact, /class="context-number">75%</);
  assert.equal(detail(autoCompact).split('\n').slice(0, 4).join('\n'), [
    '来源：Claude Code 状态栏', '本次上下文输入 300,562 tokens（含缓存）',
    '模型窗口 1,000,000 tokens，已用 30.1%', '自动压缩窗口约 400,000 tokens，已用 75%',
  ].join('\n'));
  assert.match(detail(autoCompact), /\n圆环是自动压缩窗口的已用比例/);
  assert.doesNotMatch(detail(autoCompact), /窗口容量|窗口已用|上下文窗口里已用的比例/);
  // Before 2.1.336, or with auto-compact off, the share is of the model window: one window, as before.
  const modelWindow = native({ usedPercentage: 30, inputTokens: 300562 });
  assert.match(detail(modelWindow), /本次上下文输入 300,562 tokens（含缓存）\n窗口容量 1,000,000 tokens\n窗口已用 30%\n上下文窗口里已用的比例/);
  assert.match(modelWindow, /aria-label="上下文窗口已用比例"/);
  assert.doesNotMatch(detail(modelWindow), /自动压缩/);
  // Too coarse to infer a size: the share alone.
  assert.match(detail(native({ usedPercentage: 8, inputTokens: 16000 })), /模型窗口 1,000,000 tokens，已用 1.6%\n自动压缩窗口已用 8%（比例太粗，推算不出窗口大小）/);
  assert.match(detail(native({ usedPercentage: 100, inputTokens: 400000 })), /自动压缩窗口已用 100%（比例太粗/);
  setLocale('en');
  try {
    assert.match(detail(native({ usedPercentage: 75, inputTokens: 300562 })),
      /Model window: 1,000,000 tokens, 30.1% used\nAuto-compact window: about 400,000 tokens, 75% used\nThe ring is the share of the auto-compact window/);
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
  // 14,295 of 1,048,576 tokens: agy says 1.3632774353027344%.
  const line = agySample('subscription-status.json');
  const html = renderAgy({ statusLineManaged: true, statusLine: line });
  const context = /<span[^>]*session-context-usage[^>]*>/;
  assert.match(html, /session-context-usage.*?class="context-number">1%</s);
  assert.equal(attribute(html, context, 'data-tip'), '上下文：1.36%');
  assert.match(attribute(html, context, 'data-tip-detail'), /\n窗口已用 1.36%\n/);
  // The 5h and 7d windows: 0.10105% and 9.5915% used.
  const five = /<span[^>]*data-quota-window="5h"[^>]*>/, seven = /<span[^>]*data-quota-window="7d"[^>]*>/;
  assert.match(html, /data-quota-window="5h".*?class="context-number">0%</s);
  assert.match(html, /data-quota-window="7d".*?class="context-number">10%</s);
  assert.match(attribute(html, five, 'data-tip-detail'), /订阅 5h 窗口已用 0.1%，剩余 99.9%。/);
  assert.match(attribute(html, seven, 'data-tip-detail'), /订阅 7d 窗口已用 9.59%，剩余 90.41%。/);
  // The ring keeps the exact share; its colour follows the number shown (69.6% shows 70%: orange).
  assert.match(html, /data-quota-window="7d".*?stroke-dasharray="9.59/s);
  const level = renderAgy({ statusLineManaged: true, statusLine: { ...line, sevenDay: { usedPercentage: 69.6 }, usedPercentage: 39.6 } });
  assert.match(level, /data-quota-window="7d".*?data-level="warn".*?>70%</s);
  assert.match(level, /session-context-usage.*?data-level="mid".*?>40%</s);
  // agy's share is of its whole window, never Claude Code's auto-compact window.
  const apart = renderAgy({ statusLineManaged: true, statusLine: { ...statusLine, usedPercentage: 30.4, inputTokens: 200000 } });
  assert.match(attribute(apart, context, 'data-tip-detail'), /窗口容量 1,000,000 tokens\n窗口已用 30.4%/);
  assert.doesNotMatch(apart, /自动压缩/);
  // Claude Code: as before.
  const claude = native({ usedPercentage: 30.4, inputTokens: 304000, fiveHour: { usedPercentage: 71.3 } });
  assert.match(claude, /session-context-usage.*?>30.4%</s);
  assert.match(claude, /data-quota-window="5h".*?>71.3%</s);
});

test('an Antigravity subscription shows the current model\'s quota group, and both groups on hover', () => {
  const detail = (html: string, label: string) => attribute(html, new RegExp(`<span[^>]*data-quota-window="${label}"[^>]*>`), 'data-tip-detail');
  const gemini = renderAgy({ statusLineManaged: true, statusLine: agySample('subscription-status.json', 'Gemini 4 Neon (XHigh)') });
  assert.match(gemini, /data-quota-window="7d"[^>]*data-quota-group="gemini".*?>10%</s);
  // Both groups, named, each with its share and reset; an unused 5h window of the other group has no reset time.
  assert.match(detail(gemini, '5h'), /^Gemini 模型（当前模型）：\n订阅 5h 窗口已用 0.1%，剩余 99.9%。\n.*刷新（还有 4时5\d分）。\nClaude 和 GPT 模型：\n订阅 5h 窗口已用 0%，剩余 100%。\n重置时间未上报。\n截至/s);
  assert.match(detail(gemini, '7d'), /^Gemini 模型（当前模型）：\n订阅 7d 窗口已用 9.59%，剩余 90.41%。\n.*刷新.*\nClaude 和 GPT 模型：\n订阅 7d 窗口已用 1.4%，剩余 98.6%。\n.*刷新/s);
  assert.match(detail(gemini, '7d'), /Antigravity 订阅的额度分两组各自计算：Gemini 模型（含 Orchestrator）一组，Claude 和 GPT 模型一组。/);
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
    assert.match(detail(english, '7d'), /Antigravity subscription usage counts in two groups of its own: Gemini models \(Orchestrator included\)/);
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
