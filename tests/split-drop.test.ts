import assert from 'node:assert/strict';
import test from 'node:test';
import { beginChatDrag, chatDragType, currentChatDrag, draggedChatPayload, endChatDrag, loadDesktopState, shownIn, type ChatTarget } from '../src/renderer/desktop-state';

const chat = (id: string): ChatTarget => ({ workspaceId: 'w', sessionId: id, title: id });
const [a, b, c] = [chat('a'), chat('b'), chat('c')];
const single = { split: false, active: 'primary' as const, panes: { primary: a, secondary: b }, tabs: { primary: [a], secondary: [] } };
const pair = { split: true, active: 'secondary' as const, panes: { primary: a, secondary: b }, tabs: { primary: [a], secondary: [b] } };

test('the pane already showing a conversation', () => {
  assert.equal(shownIn(pair, b), 'secondary');
  assert.equal(shownIn(pair, a), 'primary');
  assert.equal(shownIn(pair, c), undefined);
  assert.equal(shownIn(single, b), undefined, 'the hidden secondary pane is not on screen');
  assert.equal(shownIn({ split: true, panes: { primary: { workspaceId: 'w', sessionId: '', title: '', draft: true }, secondary: null } }, c), undefined);
});

test('a saved legacy split layout migrates both conversations into primary tabs without data loss', () => {
  const read = (value: unknown) => loadDesktopState({ getItem: () => JSON.stringify(value) });
  const two = read({ split: true, active: 'secondary', panes: { primary: a, secondary: b } });
  assert.deepEqual([two.split, two.active, two.panes.primary?.sessionId, two.panes.secondary], [false, 'primary', 'a', null]);
  assert.deepEqual(two.tabs, { primary: [a, b], secondary: [] }, 'legacy split panes merge cleanly into primary tabs');
  const tabbed = read({ split: false, panes: { primary: b }, tabs: { primary: [a, b, { sessionId: 1 }], secondary: [c] } });
  assert.deepEqual(tabbed.tabs, { primary: [a, b], secondary: [] }, 'malformed tabs dropped, a closed pane has none');
});

test('a cross-window drag pins the preview and transfers its position without keeping a cancelled drag alive', () => {
  const data = new Map<string, string>();
  const drag = { setData(key: string, value: string) { data.set(key, value); } } as DataTransfer;
  const preview = { ...a, preview: true as const };
  const position = { message: 'm1', turn: 'turn', after: 3, offset: -22 };
  try {
    beginChatDrag(drag, preview, position);
    assert.equal(currentChatDrag(), preview);
    assert.equal(drag.effectAllowed, 'copyMove');
    const drop = draggedChatPayload(data.get(chatDragType)!)!;
    assert.deepEqual(drop.chat, a);
    assert.deepEqual(drop.readingPosition, position);
    assert.equal(typeof drop.sourceWindowId, 'string');
  } finally { endChatDrag(); }
  assert.equal(currentChatDrag(), null);
});

test('a malformed drop is ignored, a bad reading position alone still opens the tab', () => {
  for (const text of ['{', 'null', '{}', JSON.stringify({ ...a, sessionId: 10 })]) {
    assert.equal(draggedChatPayload(text), null);
  }
  const decode = (position: object) => draggedChatPayload(JSON.stringify({ ...b, readingPosition: position }));
  const raw = JSON.stringify({ ...b, readingPosition: { message: 'id', after: 7, offset: 123 } });
  assert.deepEqual(draggedChatPayload(raw.replace('123', '1e999')), { chat: b });
  assert.deepEqual(decode({ message: 'm', after: [], offset: 0 }), { chat: b });
  const long = 'x'.repeat(1024);
  assert.deepEqual(decode({ message: long, turn: long, after: -1, offset: -20.1 })?.readingPosition,
    { message: long.slice(0, 512), turn: long.slice(0, 256), after: 0, offset: -20 });
});
