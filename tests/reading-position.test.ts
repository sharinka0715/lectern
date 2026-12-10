import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { ChatMessage } from '../src/shared/types';
import { closeChatTab, closeSplit, desktopState, openChat, placeChatTab, setDesktop, splitChat, type ChatTarget } from '../src/renderer/desktop-state';
import { anchorIndex, keepReading, readingAnchor, takeReading } from '../src/renderer/reading-position';

const message = (id: string, recordUuid?: string): ChatMessage =>
  ({ id, role: recordUuid ? 'user' : 'assistant', text: id, tools: [], source: 'jsonl', status: 'complete', ...(recordUuid && { recordUuid }) });
/** Turns 0–2 as a reader numbers them: a prompt with its record, then a reply (turn 1 has two). */
const read = (base = 0) => [
  message(`s:turn:${base}:user`, 'u0'), message(`s:turn:${base}:assistant`),
  message(`s:turn:${base + 1}:user`, 'u1'), message(`s:turn:${base + 1}:assistant`), message(`s:turn:${base + 1}:notice`),
  message(`s:turn:${base + 2}:user`, 'u2'), message(`s:turn:${base + 2}:assistant`),
];

test('a reading position names its message and where it is in its turn', () => {
  const messages = read();
  assert.deepEqual(readingAnchor(messages, 's:turn:1:notice', -40), { message: 's:turn:1:notice', turn: 'u1', after: 2, offset: -40 });
  assert.deepEqual(readingAnchor(messages, 's:turn:0:user', 12), { message: 's:turn:0:user', turn: 'u0', after: 0, offset: 12 });
  // A loaded page that starts inside a turn: no prompt before the first reply.
  assert.deepEqual(readingAnchor(messages.slice(1), 's:turn:0:assistant', 0), { message: 's:turn:0:assistant', after: 0, offset: 0 });
  assert.equal(readingAnchor(messages, 'gone', 0), undefined);
});

test('the position comes back by its id, or by its turn when a fresh read numbered the turns anew', () => {
  const messages = read(), position = readingAnchor(messages, 's:turn:1:assistant', -10)!;
  assert.equal(anchorIndex(messages, position), 3, 'the same reader: its id');
  // A fresh read numbers turns from the newest: the same ids now belong to other turns.
  const fresh = [message('s:turn:7:user', 'older'), message('s:turn:7:assistant'), ...read(0).map((m, i) => ({ ...m, id: `x${i}` }))];
  fresh[2] = { ...fresh[2], id: 's:turn:1:assistant' };
  assert.equal(anchorIndex(fresh, position), 5, 'an id now in another turn is not it: the turn finds it');
  assert.equal(anchorIndex(read().slice(5), position), -1, 'its turn is not loaded (its page was dropped)');
  assert.equal(anchorIndex(read(), { ...position, message: 'other', after: 9 }), 4, 'at most the last message of its turn');
  const early = readingAnchor(messages.slice(1), 's:turn:0:assistant', 0)!;
  assert.equal(anchorIndex(messages, early), 1, 'before any loaded prompt: its id, older pages loaded since or not');
  assert.equal(anchorIndex(fresh, early), -1);
});

function tabs(t: TestContext, list: ChatTarget[]) {
  const saved = desktopState();
  setDesktop({ split: false, active: 'primary', panes: { primary: list[0], secondary: null }, tabs: { primary: list, secondary: [] } });
  t.after(() => setDesktop(saved));
}
const chat = (sessionId: string): ChatTarget => ({ workspaceId: 'w', sessionId, title: sessionId });
const at = { message: 'm', turn: 'u', after: 1, offset: -20 };

test('a tab keeps where it was read until it shows again', t => {
  tabs(t, [chat('a'), chat('b')]);
  keepReading(chat('a'), at);
  openChat('primary', chat('b'));
  assert.deepEqual(takeReading(chat('a')), at);
  assert.equal(takeReading(chat('a')), undefined, 'taken: the transcript showing it has it now');
  keepReading(chat('a'), at);
  keepReading(chat('a'), undefined);
  assert.equal(takeReading(chat('a')), undefined, 'left at the latest message: nothing to bring back');
  keepReading(chat('c'), at);
  assert.equal(takeReading(chat('c')), undefined, 'no tab (closed, or replaced in place): nothing kept');
});

test('closing a tab forgets where it was read; moving it to the other pane does not', t => {
  tabs(t, [chat('a'), chat('b'), chat('c'), chat('d')]);
  keepReading(chat('b'), at);
  keepReading(chat('c'), at);
  closeChatTab('primary', chat('b'));
  assert.equal(takeReading(chat('b')), undefined, 'closed');
  splitChat(chat('c'), 'right');
  assert.equal(desktopState().panes.secondary?.sessionId, 'c');
  keepReading(chat('a'), at);
  placeChatTab(chat('a'), 'secondary');
  assert.deepEqual(takeReading(chat('c')), at, 'moved beside');
  assert.deepEqual(takeReading(chat('a')), at, 'moved to the other pane');
  keepReading(chat('c'), at);
  closeSplit('secondary');
  assert.equal(takeReading(chat('c')), undefined, 'its pane closed with it');
});
