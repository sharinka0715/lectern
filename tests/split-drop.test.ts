import assert from 'node:assert/strict';
import test from 'node:test';
import { loadDesktopState, planChatDrop, shownIn, unfocusedChat, type ChatTarget } from '../src/renderer/desktop-state';

const chat = (id: string): ChatTarget => ({ workspaceId: 'w', sessionId: id, title: id });
const [a, b, c] = [chat('a'), chat('b'), chat('c')];
const single = { split: false, active: 'primary' as const, panes: { primary: a, secondary: b }, tabs: { primary: [a], secondary: [] } };
const pair = { split: true, active: 'secondary' as const, panes: { primary: a, secondary: b }, tabs: { primary: [a], secondary: [b] } };

test('one pane: any conversation but its only tab splits the screen', () => {
  for (const edge of ['left', 'right', 'top', 'bottom'] as const) {
    assert.deepEqual(planChatDrop(single, { ...a, title: 'renamed' }, edge), { kind: 'none' }, edge);
    assert.deepEqual(planChatDrop(single, b, edge), { kind: 'split' }, 'a stale secondary pane does not count');
    assert.deepEqual(planChatDrop({ ...single, tabs: { primary: [a, c], secondary: [] } }, a, edge), { kind: 'split' },
      'the shown tab of several moves into a pane of its own');
  }
  assert.deepEqual(planChatDrop(single, null, 'right'), { kind: 'split' }, 'a drag from elsewhere is decided at the drop');
});

test('two panes: a conversation goes to the side it is dropped on; moving the other pane\'s only tab merges them', () => {
  for (const [first, second] of [['left', 'right'], ['top', 'bottom']] as const) {
    assert.deepEqual(planChatDrop(pair, a, first), { kind: 'none' }, 'its own side');
    assert.deepEqual(planChatDrop(pair, b, second), { kind: 'none' }, 'its own side');
    assert.deepEqual(planChatDrop(pair, a, second), { kind: 'merge', view: 'secondary' });
    assert.deepEqual(planChatDrop(pair, b, first), { kind: 'merge', view: 'primary' });
    assert.deepEqual(planChatDrop(pair, c, first), { kind: 'open', view: 'primary' });
    assert.deepEqual(planChatDrop(pair, c, second), { kind: 'open', view: 'secondary' });
    const more = { ...pair, tabs: { primary: [a, c], secondary: [b] } };
    assert.deepEqual(planChatDrop(more, a, second), { kind: 'open', view: 'secondary' }, 'the left pane keeps a tab: it stays');
  }
});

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

test('the conversation the pane without the focus shows, which the sidebar marks apart', () => {
  assert.equal(unfocusedChat(pair), a, 'the focus is on the secondary pane');
  assert.equal(unfocusedChat({ ...pair, active: 'primary' }), b, 'the focus moved: the two swap');
  assert.equal(unfocusedChat(single), null, 'one pane on screen: nothing to mark, even with a stale secondary');
  assert.equal(unfocusedChat({ ...pair, panes: { primary: null, secondary: b } }), null, 'the other pane is empty');
  assert.equal(unfocusedChat({ ...pair, panes: { primary: { ...b, title: 'old' }, secondary: b } }), null, 'the focused conversation is never marked as the other one');
  const draft: ChatTarget = { workspaceId: 'w2', sessionId: '', title: '', draft: true };
  assert.equal(unfocusedChat({ ...pair, panes: { primary: draft, secondary: b } }), draft, 'a new-chat draft counts');
});
