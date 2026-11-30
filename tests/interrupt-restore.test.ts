import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { boxHolds, canInterruptTurn, turnComposer } from '../src/core/turn-controls';
import { classifySessionScreen } from '../src/core/screen';
import { MessageDisplay } from '../src/core/message-display';
import { TranscriptStore } from '../src/core/transcript-store';
import { performTurnAction, STOP_PLACEHOLDER, type TurnDriver } from '../src/backend/native-turn-controls';
import { planStop, stopShown } from '../src/renderer/stop-intent';
import type { ChatMessage } from '../src/shared/types';

// Stopping a turn like Claude Code's Esc (2.1.300–2.1.332 alike): with nothing answered yet, its box
// empty and nothing queued, Claude Code puts the prompt back into its box and out of the conversation.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/interrupt-restore/${name}`, import.meta.url), 'utf8');
const tall = Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 行：这是一条很长的多行提示词，用来看输入框放不下时会怎样`).join('\n') + '\nend ccm:tall';

test('a box too short for the prompt shows its last rows, and still holds it', () => {
  // 2.1.326+: "↑ 16 more" in the upper border, no ❯ row shown.
  const scrolled = turnComposer(fixture('tall-2.1.332.txt'));
  assert.equal(scrolled?.partial, true);
  assert.equal(scrolled?.empty, false);
  assert.match(scrolled!.text, /^第 17 行/u);
  assert.ok(boxHolds(scrolled, tall));
  // Up to 2.1.321 the first row shown starts with ❯ anyway.
  const older = turnComposer(fixture('tall-2.1.300.txt'));
  assert.equal(older?.partial, undefined);
  assert.match(older!.text, /^第 17 行/u);
  assert.ok(boxHolds(older, tall));
  // Not another prompt that merely ends the same way, nor a short box's suffix.
  assert.ok(!boxHolds(scrolled, '另一条提示词\nend ccm:tall'));
  assert.ok(!boxHolds({ text: 'end ccm:tall' }, tall));
});

test('a prompt wrapped by the box is the same prompt', () => {
  const prompt = '请帮我把这个仓库里所有和中断相关的逻辑梳理一遍，列出每个入口、每种状态之间怎样转换，并标出哪些地方依赖终端画面、哪些地方依赖 JSONL 记录，最后给出改进建议 ccm:ir-wrap';
  const box = turnComposer(fixture('wrap-2.1.330.txt'));
  assert.notEqual(box?.text, prompt, 'the box breaks it where it wraps');
  assert.ok(boxHolds(box, prompt));
  assert.ok(!boxHolds(box, prompt.replace('改进建议', '修改建议')));
});

test('waiting to send a failed request again is a running turn (2.1.321 shows nothing else)', () => {
  const view = fixture('retrying-2.1.321.txt');
  assert.equal(turnComposer(view)?.running, true);
  assert.equal(classifySessionScreen(view).status, 'working');
  assert.equal(canInterruptTurn(view, 'busy'), true);
});

const row = (data: object) => JSON.stringify({ sessionId: 'S', ...data }) + '\n';
const prompt = (uuid: string, parent: string | null, text: string) => row({ type: 'user', uuid, parentUuid: parent,
  promptSource: 'typed', origin: { kind: 'human' }, message: { role: 'user', content: text } });
const answer = (uuid: string, parent: string, text: string) => row({ type: 'assistant', uuid, parentUuid: parent,
  message: { id: `m-${uuid}`, role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text }] } });
const users = (display: MessageDisplay) => display.getMessages().filter(m => m.role === 'user').map(m => m.text);

test('the stopped prompt goes by its record, not by an earlier one with the same words', () => {
  const display = new MessageDisplay('S');
  display.ingestJsonl(prompt('u1', null, '开始') + answer('a1', 'u1', '好的') + prompt('u2', 'a1', '继续') + answer('a2', 'u2', '第一次'));
  display.optimisticUser('继续');
  display.ingestJsonl(prompt('u3', 'a2', '继续'));
  const stopped = display.stoppedPrompt()!;
  assert.equal(stopped.uuid, 'u3');
  assert.equal(display.takeBack(stopped), 'u3');
  assert.deepEqual(users(display), ['开始', '继续']);
  // The next prompt follows the answer before the stopped one, and shows (2.1.330 froze here).
  display.optimisticUser('换个说法');
  display.ingestJsonl(prompt('u4', 'a2', '换个说法') + answer('a4', 'u4', '新的回答'));
  assert.deepEqual(users(display), ['开始', '继续', '换个说法']);
  assert.equal(display.getMessages().at(-1)?.text, '新的回答');
});

test('a prompt record read after the stop is taken back by when it came, not by its words', () => {
  const display = new MessageDisplay('S');
  display.ingestJsonl(prompt('u1', null, '继续') + answer('a1', 'u1', '第一次'));
  display.optimisticUser('继续');
  const stopped = display.stoppedPrompt()!;
  assert.equal(stopped.uuid, undefined);
  assert.equal(display.takeBack(stopped), undefined);
  assert.deepEqual(users(display), ['继续'], 'its unsaved bubble goes');
  display.ingestJsonl(prompt('u2', 'a1', '继续'));
  assert.deepEqual(users(display), ['继续', '继续'], 'then its record comes');
  assert.equal(display.takeBack(stopped), 'u2');
  assert.deepEqual(users(display), ['继续']);
});

test('a new prompt is never hidden under a cut put on an earlier one', () => {
  const store = new TranscriptStore('S');
  const records = (text: string) => text.trim().split('\n').map(line => JSON.parse(line));
  store.append(records(prompt('u1', null, '继续') + answer('a1', 'u1', '一') + prompt('u2', 'a1', '再来') + answer('a2', 'u2', '二')));
  store.rewindBefore('u1');
  store.append(records(prompt('u3', 'a2', '新问题')));
  assert.equal(store.leafUuid, 'u3');
});

test('a prompt a stop kept shows "interrupted" even with nothing answered', () => {
  const display = new MessageDisplay('S');
  display.ingestJsonl(prompt('u1', null, '慢慢来'));
  display.markStopped();
  const stub = display.getMessages().find(m => m.role === 'assistant');
  assert.deepEqual([stub?.interrupted, stub?.text, stub?.source, stub?.status], [true, '', 'jsonl', 'complete']);
  // Claude Code's own record of it, with a queued prompt sent right after (2.1.300–2.1.332).
  const read = new MessageDisplay('S');
  read.ingestJsonl(prompt('u1', null, '慢慢来') + row({ type: 'user', uuid: 'i1', parentUuid: 'u1', promptId: 'p',
    message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }) + prompt('u2', 'i1', '排队的') + answer('a2', 'u2', '好'));
  assert.deepEqual(read.getMessages().map(m => [m.role, m.text, !!m.interrupted]), [['user', '慢慢来', false], ['assistant', '', true], ['user', '排队的', false], ['assistant', '好', false]]);
});

const ruler = '────────────────────────';
const box = (text: string, running: boolean) => [...(running ? ['✻ Thinking… (esc to interrupt)', ''] : []), ruler, '❯ ' + text, ruler,
  running ? '  ⏸ manual mode on · esc to interrupt' : '  ⏸ manual mode on', ''].join('\n');
/** A pane whose screen the keys change; `stop` leaves `afterStop` in the box. */
function pane(afterStop: string) {
  let view = box('', true), reads = 0;
  const keys: string[] = [], pasted: string[] = [];
  const frame = () => ({ paneId: '%9', panePid: 21, viewport: view, nativeStatus: 'busy' });
  const driver: TurnDriver = {
    frame: async () => { reads++; return frame(); },
    pasteForTurn: async text => { pasted.push(text); view = box(text, true); },
    keyForTurn: async (key, _footer, observe) => {
      keys.push(key);
      view = key === 'stop' ? box(view.includes(`❯ ${STOP_PLACEHOLDER}\n`) ? STOP_PLACEHOLDER : afterStop, false) : key === 'erase' ? box('', false) : view;
      return observe ? frame() : undefined;
    },
  };
  return { driver, keys, pasted, reads: () => reads };
}

test('a stop reads what Claude Code put back in the same command as the key', async () => {
  const { driver, keys, reads } = pane('Early stop');
  assert.deepEqual(await performTurnAction(driver, '%9', 21, { kind: 'stop' }), { restoredDraft: 'Early stop' });
  assert.deepEqual(keys, ['stop']);
  assert.equal(reads(), 1, 'one read before the key, none after');
  // Kept: nothing comes back (background subagents may keep Claude Code busy meanwhile).
  assert.equal(await performTurnAction(pane('').driver, '%9', 21, { kind: 'stop' }), undefined);
});

test('with a draft in Lectern\'s box the prompt stays: a placeholder typed first, then erased', async () => {
  const { driver, keys, pasted } = pane('should not come back');
  assert.equal(await performTurnAction(driver, '%9', 21, { kind: 'stop', keepPrompt: true }), undefined);
  assert.deepEqual(pasted, [STOP_PLACEHOLDER]);
  assert.deepEqual(keys, ['stop', 'erase']);
});

test('the stop shows at once what Claude Code will do, and only in its own chat', () => {
  const message = (id: string, role: 'user' | 'assistant', text: string, tools: ChatMessage['tools'] = []) =>
    ({ id, role, text, tools, source: 'jsonl', status: 'streaming' }) as ChatMessage;
  const early = [message('u0', 'user', '前一条'), message('r0', 'assistant', '回答'), message('u1', 'user', '早停'), message('r1', 'assistant', '',
    [{ id: 't', name: 'thinking', input: '', result: '想一想', thought: {} }])];
  const plan = planStop(early, 's', { draft: '', queued: 0, sending: false }, 1);
  assert.deepEqual([plan.takeBack, plan.text, plan.userId], [true, '早停', 'u1'], 'thinking is no answer');
  assert.deepEqual(stopShown(early, plan, 's')?.map(m => m.id), ['u0', 'r0']);
  assert.equal(stopShown(early, plan, 'other chat'), early);
  const late = [...early.slice(0, 3), message('r1', 'assistant', '回答了一半')];
  const kept = planStop(late, 's', { draft: '', queued: 0, sending: false });
  assert.equal(kept.takeBack, false);
  assert.equal(stopShown(late, kept, 's')?.at(-1)?.interrupted, true);
  // A draft in Lectern's box, or a queued message: the prompt stays.
  assert.deepEqual([planStop(early, 's', { draft: '草稿', queued: 0, sending: false })].map(p => [p.takeBack, p.keepPrompt]), [[false, true]]);
  assert.equal(planStop(early, 's', { draft: '', queued: 1, sending: false }).takeBack, false);
});
