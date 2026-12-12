import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCodexScreen } from '../src/codex/screen';
import { joinStatusRows, parseCodexStatusLine } from '../src/codex/status-line';

// Lectern's status line: model, reasoning, run-state, context-used, used-tokens, thread-id, five-hour-limit,
// weekly-limit, approval-mode, permissions, fast-mode (codex 0.177.3, --no-daemon, captured in the sandbox).
const line = (name: string) => parseCodexScreen(readFileSync(new URL(`./fixtures/codex/screens/${name}.ansi`, import.meta.url), 'utf8')).statusLine!;

test('codex status line: every item read by its words, the limits as used and left percent', () => {
  const both = line('chatgpt-both-limits');
  assert.deepEqual(both.items, ['gpt-fake', 'medium', 'Ready', 'Context 0% used', '5.03K used', '01a26951-278e-7d23-be9a-32525d7a1e64',
    '5h 75% left', 'weekly 60% left', 'Ask for approval', 'Workspace', 'Standard']);
  assert.deepEqual({ ...both, items: undefined }, { items: undefined, truncated: false, unknown: [], model: 'gpt-fake', reasoning: 'medium', runState: 'Ready',
    contextUsedPercent: 0, usedTokens: { text: '5.03K used', tokens: 5030 }, threadId: '01a26951-278e-7d23-be9a-32525d7a1e64',
    fiveHour: { label: '5h', leftPercent: 75, usedPercent: 25 }, weekly: { label: 'weekly', leftPercent: 60, usedPercent: 40 },
    approval: 'Ask for approval', permissions: 'Workspace', serviceTier: 'Standard' });
  // The real account (read-only, no message sent): xhigh, the granular approval policy.
  const real = line('real-start');
  assert.deepEqual([real.model, real.reasoning, real.runState, real.approval, real.permissions, real.serviceTier], ['GPT-6.3-Astra', 'xhigh', 'Ready', 'granular', 'Workspace', 'Standard']);
  assert.deepEqual([real.fiveHour?.usedPercent, real.weekly?.usedPercent, real.usedTokens], [9, 1, undefined]);
});

test('codex status line: items Codex has no value for yet are left out, the rest still read', () => {
  // Weekly window only (what a real account reported in December 2026), no limits at all, nothing used yet.
  const weekly = line('chatgpt-weekly-only');
  assert.deepEqual([weekly.fiveHour, weekly.weekly?.leftPercent, weekly.approval], [undefined, 60, 'Ask for approval']);
  const none = line('chatgpt-no-limits');
  assert.deepEqual([none.fiveHour, none.weekly, none.usedTokens?.tokens, none.permissions], [undefined, undefined, 5030, 'Workspace']);
  const fresh = line('chatgpt-startup-no-limits');
  assert.deepEqual([fresh.usedTokens, fresh.threadId, fresh.unknown], [undefined, '01a26951-2706-78b0-8935-59ef8581afb7', []]);
  // A custom provider still gets limits from the response headers (the fake sends them); before any reply none.
  assert.equal(line('idle-empty').fiveHour, undefined);
  assert.equal(line('idle-after-reply').weekly?.leftPercent, 60);
  // Run state follows the turn.
  assert.equal(line('busy-working').runState, 'Working');
  assert.equal(line('reconnecting').runState, 'Thinking');
});

test('codex status line: wrapped onto three rows, then cut with "…" in narrow panes', () => {
  // 80 columns: the thread id breaks after a hyphen; 3 rows hold all of it.
  const eighty = line('plain16-busy-80');
  assert.deepEqual([eighty.truncated, eighty.threadId, eighty.serviceTier], [false, '01a26948-7a6e-79d1-aa8e-eed604d8e713', 'Standard']);
  // 60 columns: "Workspace ·…" ends on a whole item, fast-mode is lost; 40 columns lose the limits and the rest.
  const sixty = line('plain16-busy-60');
  assert.deepEqual([sixty.truncated, sixty.permissions, sixty.serviceTier, sixty.weekly?.leftPercent], [true, 'Workspace', undefined, 60]);
  const forty = line('plain16-busy-40');
  assert.deepEqual([forty.truncated, forty.threadId, forty.fiveHour, forty.approval], [true, '01a26948-7a6e-79d1-aa8e-eed604d8e713', undefined, undefined]);
  assert.equal(line('narrow-60-busy').truncated, true);
  // A last item cut short is not read for its value.
  const cut = parseCodexStatusLine(['  Fake Model · medium · Ready · 5h 7…']);
  assert.deepEqual([cut.fiveHour, cut.unknown], [undefined, ['5h 7']]);
});

test('codex status line: joining wrapped rows', () => {
  assert.equal(joinStatusRows(['  a · b ·', '  c']), 'a · b · c');
  assert.equal(joinStatusRows(['  a · b', '  · c']), 'a · b · c');
  assert.equal(joinStatusRows(['  x · 01a26948-7a6e-', '  79d1-aa8e-eed604d8e713 · y']), 'x · 01a26948-7a6e-79d1-aa8e-eed604d8e713 · y');
  // "Ask for" / "approval": a space inside an item.
  assert.deepEqual(parseCodexStatusLine(['  gpt-fake · weekly 60% left · Ask for', '  approval · Workspace']).approval, 'Ask for approval');
  assert.deepEqual(parseCodexStatusLine(['  gpt-fake · weekly', '  60% left']).weekly, { label: 'weekly', leftPercent: 60, usedPercent: 40 });
});

test('codex status line: the other values Codex 0.177.3 writes', () => {
  const read = (text: string) => parseCodexStatusLine(text);
  assert.deepEqual([read('GPT-5.5 · high · Waiting · never · Full Access · Fast').approval, read('m · never · Full Access').permissions], ['never', 'Full Access']);
  assert.equal(read('m · default · Starting').runState, 'Starting');
  assert.equal(read('m · default').reasoning, 'default');
  assert.deepEqual(read('m · Context 93% left · 1.2M used').contextLeftPercent, 93);
  assert.equal(read('m · 1.2M used').usedTokens?.tokens, 1_200_000);
  assert.deepEqual(read('m · daily 30% left').otherLimits, [{ label: 'daily', leftPercent: 30, usedPercent: 70 }]);
  // A permission profile shows its id, a custom effort its name: not taken for another item.
  assert.deepEqual(read('m · medium · Ready · my-profile').unknown, ['my-profile']);
  assert.equal(line('full-access').approval, 'Approve for me');
});
