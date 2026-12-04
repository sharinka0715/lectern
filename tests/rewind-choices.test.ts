import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readRewind } from '../src/core/turn-controls';
import { classifySessionScreen } from '../src/core/screen';
import { checkpointPosition, performTurnAction, type TurnDriver } from '../src/backend/native-turn-controls';
import { rewindChoices, type RewindChoice } from '../src/shared/turn-controls';
import { rewindCodeNote, rewindText } from '../src/renderer/RewindConfirm';

// Claude Code's /rewind with code changes (Write/Edit since the prompt), summaries and long lists;
// pages from real Claude Code 2.1.300–2.1.337 in the matrix sandbox (fake content).
const page = (name: string) => readFileSync(new URL(`./fixtures/rewind-choices/${name}.txt`, import.meta.url), 'utf8');
const all: RewindChoice[] = ['Restore code and conversation', 'Restore conversation', 'Restore code', 'Summarize from here', 'Summarize up to here', 'Never mind'];

test('every confirmation page reads, whatever follows or precedes its choices', () => {
  for (const version of ['2.1.330', '2.1.332']) {
    const menu = readRewind(page(`${version}-code-confirm`))!;
    assert.deepEqual(menu.rows.map(row => row.label), all, version);
    assert.deepEqual([menu.stage, menu.focused, menu.message], ['confirm', 0, 'Edit the file ccm:gitbot3']);
    assert.deepEqual(menu.notes, ['The conversation goes back to before this message.', 'The code will be restored -1 in a.txt.']);
    assert.match(menu.warnings![0], /^Restored files go back whole/u);
    assert.deepEqual(rewindChoices(menu), all);
  }
  // Up to 2.1.321 the choices scroll: "↓ 5." marks more below, "Never mind" not shown yet.
  for (const version of ['2.1.300', '2.1.321']) {
    const menu = readRewind(page(`${version}-code-confirm`))!;
    assert.deepEqual([menu.rows.length, menu.after, menu.rows.at(-1)?.label], [5, 1, 'Summarize up to here'], version);
    assert.deepEqual(rewindChoices(menu), all);
  }
  assert.deepEqual(readRewind(page('2.1.300-code-confirm'))!.warnings, ['Rewinding does not affect files edited manually or via bash.']);
  // Nothing Write or Edit changed since: four choices; Bash changes only add a warning.
  const plain = ['Restore conversation', 'Summarize from here', 'Summarize up to here', 'Never mind'];
  for (const name of ['2.1.332-nochange-confirm', '2.1.300-nochange-confirm', '2.1.332-bashonly-confirm']) assert.deepEqual(rewindChoices(readRewind(page(name))!), plain, name);
  assert.deepEqual(readRewind(page('2.1.332-bashonly-confirm'))!.warnings, ["Files that changed while commands ran can't be restored."]);
});

test('a focused summary shows its context field, empty or typed', () => {
  const focused = readRewind(page('2.1.332-summarize-focused'))!;
  assert.deepEqual([focused.focused, focused.rows[3]], [3, { label: 'Summarize from here', input: '' }]);
  assert.deepEqual(focused.notes, ['Messages after this point will be summarized.']);
  assert.equal(readRewind(page('2.1.332-summarize-typed'))!.rows[3].input, 'keep the edits short');
  assert.deepEqual(readRewind(page('2.1.332-summarize-upto-focused'))!.rows[4], { label: 'Summarize up to here', input: '' });
  assert.equal(readRewind(page('2.1.300-summarize-focused'))!.rows[3].input, '');
  // 2.1.326 drops "Never mind" while "Summarize up to here" is focused, with no arrow for it.
  const cut = readRewind(page('2.1.326-summarize-upto-focused'))!;
  assert.deepEqual([cut.rows.length, cut.focused, cut.rows[4]], [5, 4, { label: 'Summarize up to here', input: '' }]);
});

test('the list shows each prompt\'s code changes, as Lectern words them', () => {
  const list = readRewind(page('2.1.332-code-list'))!;
  assert.deepEqual(list.rows.map(row => row.detail), ['No code changes', 'a.txt +1', 'a.txt +1', "Can't restore b.txt (changed while a command ran)", 'No code changes', undefined]);
  assert.equal(rewindText('No code changes'), '无代码改动');
  assert.equal(rewindText("Can't restore b.txt (changed while a command ran)"), '无法恢复 b.txt（命令运行时改动）');
  assert.equal(rewindText('a.txt +1'), 'a.txt +1');
  assert.equal(rewindCodeNote(readRewind(page('2.1.332-code-confirm'))!.notes), '代码将恢复：a.txt（-1）');
  assert.equal(rewindCodeNote(readRewind(page('2.1.332-nochange-confirm'))!.notes), '这条消息之后没有可恢复的代码改动。');
});

/** The confirmation with choice `n` (1-based) focused, as Claude Code redraws it. */
const focus = (text: string, n: number) => text.replace(/❯ (\d+)\. /u, '  $1. ').replace(new RegExp(`  ${n}\\. ([^\\n]*?)\\s*$`, 'mu'),
  (_, label: string) => `❯ ${n}. ${label}${/^Summarize/u.test(label) ? ': add context (optional)' : ''}`);
const idle = (draft: string) => ['────────────────────────', `❯ ${draft}`, '────────────────────────', '  ⏵⏵ auto mode on (shift+tab to cycle)', ''].join('\n');
function confirmation(start: string) {
  let view = start;
  const keys: string[] = [], typed: string[] = [];
  const frame = () => ({ paneId: '%1', panePid: 7, viewport: view });
  const at = () => (readRewind(view)!.before ?? 0) + readRewind(view)!.focused + 1;
  const driver: TurnDriver = {
    frame: async () => frame(),
    pasteForTurn: async () => assert.fail('no paste'),
    typeForTurn: async text => { typed.push(text); view = view.replace(': add context (optional)', `: ${text}`); return frame(); },
    keyForTurn: async key => {
      keys.push(key);
      if (key === 'down' || key === 'up') view = focus(view.replace(/(\d+\. Summarize (?:from|up to) here): [^\n]*/u, '$1'), at() + (key === 'down' ? 1 : -1));
      else if (key === 'accept') view = idle(/Restore (?:code and )?conversation|Summarize from/u.test(readRewind(view)!.rows[readRewind(view)!.focused].label) ? 'Edit the file ccm:gitbot3' : '');
      return frame();
    },
  };
  return { driver, keys, typed };
}

test('each choice is reached one row at a time and entered; a summary gets its context typed', async () => {
  const code = page('2.1.332-code-confirm'), signature = readRewind(code)!.signature;
  const cases: [RewindChoice, string[], string | undefined][] = [
    ['Restore code and conversation', ['accept'], 'Edit the file ccm:gitbot3'],
    ['Restore conversation', ['down', 'accept'], 'Edit the file ccm:gitbot3'],
    ['Restore code', ['down', 'down', 'accept'], undefined],
  ];
  for (const [choice, keys, draft] of cases) {
    const pane = confirmation(code);
    const result = await performTurnAction(pane.driver, '%1', 7, { kind: 'restore', signature, choice });
    assert.deepEqual([pane.keys, result?.restoredDraft, result?.choice], [keys, draft, choice], choice);
  }
  const summary = confirmation(code);
  const result = await performTurnAction(summary.driver, '%1', 7, { kind: 'restore', signature, choice: 'Summarize from here', context: '  keep the edits short ' });
  assert.deepEqual([summary.keys, summary.typed, result?.choice], [['down', 'down', 'down', 'accept'], ['keep the edits short'], 'Summarize from here']);
  // No code choices on this page: "Restore code" is not offered.
  const plain = page('2.1.332-nochange-confirm');
  await assert.rejects(performTurnAction(confirmation(plain).driver, '%1', 7, { kind: 'restore', signature: readRewind(plain)!.signature, choice: 'Restore code' }));
});

test('a rewind counts from the bottom of the list when only its newest prompts were read', () => {
  const list = readRewind(page('2.1.332-long-list'))!;
  const newest = Array.from({ length: 12 }, (_, i) => `Long turn ${i + 29} ccm:lg${i + 29}`);
  // The list has 40 prompts; Lectern read the last 12 (29–40). "(current)" sits right after them.
  assert.equal(checkpointPosition(list, { index: 3, prompts: newest, partial: true }), newest.length);
  assert.throws(() => checkpointPosition(list, { index: 3, prompts: newest }), /对齐/u, 'without `partial` the whole list must match');
  assert.throws(() => checkpointPosition(list, { index: 3, prompts: newest.map(text => text.replace('turn 35', 'turn 3x')), partial: true }), /对齐/u);
  const focused = readRewind(page('2.1.332-long-focused'))!;
  assert.equal(checkpointPosition(focused, { index: 0, prompts: Array.from({ length: 40 }, (_, i) => `Long turn ${i + 1} ccm:lg${i + 1}`) }), 4);
});

test('2.1.337 hints "↑/↓ to navigate" under the list: the same list, menu and waiting state as before', () => {
  // The same conversation's list in 2.1.334 and 2.1.337, three rows up from "(current)".
  const before = readRewind(page('2.1.334-long-list'))!, after = readRewind(page('2.1.337-long-list'))!;
  assert.deepEqual(after, before);
  assert.deepEqual([after.stage, after.before, after.after, after.rows[after.focused].label, after.rows.length], ['checkpoint', 2, 3, 'Prompt number 10 ccm:rs10', 9]);
  const newest = Array.from({ length: 12 }, (_, i) => `Prompt number ${i + 1} ccm:rs${i + 1}`);
  for (const index of [0, 9, 11]) assert.equal(checkpointPosition(after, { index, prompts: newest, partial: true }),
    checkpointPosition(before, { index, prompts: newest, partial: true }), `the same landing for prompt ${index + 1}`);
  const top = readRewind(page('2.1.337-code-list'))!;
  assert.deepEqual([top.focused, top.rows[0], top.after], [0, { label: 'Write the notes ccm:rsw', detail: 'notes.txt +2' }, 4]);
  const current = readRewind(page('2.1.337-list-current'))!;
  assert.deepEqual([current.rows[current.focused].label, current.before], ['(current)', 4]);
  for (const name of ['2.1.337-long-list', '2.1.337-code-list', '2.1.337-list-current', '2.1.334-long-list'])
    assert.equal(classifySessionScreen(page(name)).status, 'waiting', name);
  // The confirmation is unchanged.
  const confirm = readRewind(page('2.1.337-code-confirm'))!;
  assert.deepEqual([confirm.stage, confirm.message, rewindChoices(confirm)], ['confirm', 'Write the notes ccm:rsw', all]);
});

test('a rewind summary\'s receipt says which way, how many and the context typed', async () => {
  const { compactReceipt, summarizeDirection } = await import('../src/core/turn-progress');
  const boundary = { type: 'system', subtype: 'compact_boundary', uuid: 'b1', timestamp: '2026-11-30T10:00:00.000Z',
    compactMetadata: { trigger: 'manual', preTokens: 4224, postTokens: 3228, durationMs: 20, messagesSummarized: 15, userContext: 'keep the edits short' } };
  assert.deepEqual(compactReceipt(boundary), { id: 'b1', timestamp: '2026-11-30T10:00:00.000Z', trigger: 'manual', durationMs: 20, preTokens: 4224, postTokens: 3228,
    messagesSummarized: 15, userContext: 'keep the edits short' });
  assert.equal(summarizeDirection({ type: 'user', isCompactSummary: true, summarizeMetadata: { messagesSummarized: 15, direction: 'from' } }), 'from');
  assert.equal(summarizeDirection({ type: 'user', isCompactSummary: true }), undefined, 'a plain /compact summary');
});
