import test from 'node:test';
import assert from 'node:assert/strict';
import { DialogKeyNotSent, answerAgyDialog, writeInSpan, type AgyDialogDriver } from '../src/agy/dialog-keys';
import { agyPermissionScreen, parseAgyScreen } from '../src/agy/screen';
import { spanDigest } from '../src/agy/backend';
import { PermissionInputUnconfirmed } from '../src/backend/native-permission-actions';

const wide = '─'.repeat(120), half = '─'.repeat(60);
/** agy as its dialogs behave (the screens follow agy 1.5.27's, tests/fixtures/agy/screens): arrows move the focus, Enter
 * chooses (Write-in opens "Your answer:"), Esc skips. `questions`: more than one makes Enter move to the next. */
function fakeAgy(options = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Write-in...'], questions = 1) {
  const state = { focus: 0, question: 1, mode: 'dialog' as 'dialog' | 'field' | 'closed', typed: '', keys: [] as string[], stale: 0, refuse: 0,
    ignoreEnter: false, extra: '' };
  const render = () => {
    const top = ['', half, '> ASK me', '? Which one?', ...(state.extra ? [state.extra] : [])];
    if (state.mode === 'closed') return [...top, '  Done.', '', wide, '>', wide, '? for shortcuts', ''].join('\n');
    const rows = options.map((label, index) => `${index === state.focus ? '>' : ' '} ${index + 1}. ${label}`);
    const tail = state.mode === 'field' ? ['  Your answer:', ...(state.typed ? [`  ${state.typed}`] : []), '  enter Submit · esc Back']
      : ['  ↑/↓ Navigate · enter Select · esc Skip'];
    return [...top, 'Question', wide, `Question ${state.question}/${questions}: Which one?`, ...rows, ...tail, 'esc to cancel                    Fake Model', '', ''].join('\n');
  };
  let shown = render();
  const driver: AgyDialogDriver = {
    observe: async () => (shown = render()),
    capture: async () => (shown = render()),
    key: async (frame, span, send) => {
      if (state.refuse > 0) { state.refuse--; throw new DialogKeyNotSent(); }
      // The target's guard: the rows the key is bound to are still those of the frame read.
      if (spanDigest(frame, span) !== spanDigest(render(), span)) throw new DialogKeyNotSent();
      const before = render();
      if ('text' in send) { state.keys.push(`text:${send.text}`); state.typed += send.text; }
      else for (const key of send.keys) {
        state.keys.push(key);
        if (state.mode === 'dialog' && key === 'Down') state.focus = Math.min(options.length - 1, state.focus + 1);
        else if (state.mode === 'dialog' && key === 'Up') state.focus = Math.max(0, state.focus - 1);
        else if (key === 'Escape') state.mode = 'closed';
        else if (key === 'Enter' && !state.ignoreEnter) {
          if (state.mode === 'dialog' && /^Write-in/.test(options[state.focus])) state.mode = 'field';
          else if (state.question < questions) { state.question++; state.focus = 0; state.mode = 'dialog'; state.typed = ''; }
          else state.mode = 'closed';
        }
      }
      // A slow redraw: the command's own read still shows the screen from before the key.
      if (state.stale > 0) { state.stale--; return before; }
      return render();
    },
  };
  const card = () => agyPermissionScreen(parseAgyScreen(render()).dialog!);
  return { state, driver, card };
}

test('agy dialog keys: the third of four, two arrows then Enter, each checked; the card can go', async () => {
  const agy = fakeAgy();
  const answer = await answerAgyDialog(agy.driver, agy.card(), { kind: 'choose', number: 3 });
  assert.deepEqual(answer, { closed: true, question: 'Question 1/1: Which one?', choice: 'Gamma' });
  assert.deepEqual(agy.state.keys, ['Down', 'Down', 'Enter']);
  // Up from below works the same way; a slow redraw is read again before the next key.
  const up = fakeAgy();
  up.state.focus = 3;
  up.state.stale = 2;
  assert.equal((await answerAgyDialog(up.driver, up.card(), { kind: 'choose', number: 2 })).closed, true);
  assert.deepEqual(up.state.keys, ['Up', 'Up', 'Enter']);
});

test('agy dialog keys: a written-in answer and Esc', async () => {
  const agy = fakeAgy();
  assert.equal((await answerAgyDialog(agy.driver, agy.card(), { kind: 'write', number: 5, text: 'Herbal water;' })).closed, true);
  assert.deepEqual(agy.state.keys, ['Down', 'Down', 'Down', 'Down', 'Enter', 'text:Herbal water;', 'Enter']);
  const skip = fakeAgy();
  assert.equal((await answerAgyDialog(skip.driver, skip.card(), { kind: 'cancel' })).closed, true);
  assert.deepEqual(skip.state.keys, ['Escape']);
  // A choice that is not the write-in row cannot carry text, and the other way round.
  const wrong = fakeAgy();
  await assert.rejects(answerAgyDialog(wrong.driver, wrong.card(), { kind: 'write', number: 2, text: 'x' }));
  await assert.rejects(answerAgyDialog(wrong.driver, wrong.card(), { kind: 'choose', number: 5 }));
  await assert.rejects(answerAgyDialog(wrong.driver, wrong.card(), { kind: 'write', number: 5, text: 'two\nlines' }));
  assert.deepEqual(wrong.state.keys, []);
});

test('agy dialog keys: a refused key (nothing sent) goes again only on the same dialog with the same focus', async () => {
  // Refused once while the dialog stayed as it was: read again, sent again.
  const once = fakeAgy();
  once.state.refuse = 1;
  assert.equal((await answerAgyDialog(once.driver, once.card(), { kind: 'choose', number: 2 })).closed, true);
  assert.deepEqual(once.state.keys, ['Down', 'Enter']);
  // A row above it moved the dialog down a row: refused (nothing sent), read again, sent.
  const above = fakeAgy();
  const shifting: AgyDialogDriver = { ...above.driver, key: async (frame, span, send) => {
    above.state.extra = '└ Tip: Use /feedback to share your experience with the team.';
    return above.driver.key(frame, span, send);
  } };
  assert.equal((await answerAgyDialog(shifting, above.card(), { kind: 'choose', number: 1 })).closed, true);
  assert.deepEqual(above.state.keys, ['Enter']);
  // The focus moved in the terminal before the key: nothing more is sent.
  const moved = fakeAgy();
  const stale = moved.card();
  const driver: AgyDialogDriver = { ...moved.driver, key: async (frame, span, send) => { moved.state.focus = 2; return moved.driver.key(frame, span, send); } };
  await assert.rejects(answerAgyDialog(driver, stale, { kind: 'choose', number: 2 }), /changed|变化/u);
  assert.deepEqual(moved.state.keys, []);
  // Another dialog than the card's: nothing is sent.
  const other = fakeAgy(['Yes', 'No']);
  await assert.rejects(answerAgyDialog(other.driver, fakeAgy().card(), { kind: 'choose', number: 1 }));
  assert.deepEqual(other.state.keys, []);
});

test('agy dialog keys: the next question is not a closed card; Enter with no effect is unconfirmed', async () => {
  const two = fakeAgy(['A', 'B', 'Write-in...'], 2);
  assert.deepEqual(await answerAgyDialog(two.driver, two.card(), { kind: 'choose', number: 2 }), { closed: false, question: 'Question 1/2: Which one?', choice: 'B' });
  const deaf = fakeAgy();
  deaf.state.ignoreEnter = true;
  await assert.rejects(answerAgyDialog(deaf.driver, deaf.card(), { kind: 'choose', number: 1 }, 200), PermissionInputUnconfirmed);
  assert.deepEqual(deaf.state.keys, ['Enter'], 'never sent twice');
  // A transport failure after a key: the result is unknown.
  const lost = fakeAgy();
  const failing: AgyDialogDriver = { ...lost.driver, key: async () => { throw new Error('connection closed'); } };
  await assert.rejects(answerAgyDialog(failing, lost.card(), { kind: 'choose', number: 2 }), PermissionInputUnconfirmed);
});

test('agy dialog keys: the write-in field\'s rows, and the digest the target compares', () => {
  const screen = ['x', 'Question 1/1: Pick a color?', '> 4. Write-in...', '  Your answer:', '  Purple', '  enter Submit · esc Back', 'status', ''].join('\n');
  assert.deepEqual(writeInSpan(screen, 'Question 1/1: Pick a color?'), { top: 1, footer: 5 });
  assert.equal(writeInSpan(screen, 'Question 1/1: Other?'), undefined);
  // Trailing spaces do not count (the target drops them too), other rows do not either.
  assert.equal(spanDigest('a\nb  \nc\n', { top: 1, footer: 1 }), spanDigest('z\nb\nq', { top: 1, footer: 1 }));
  assert.notEqual(spanDigest('a\nb\n', { top: 0, footer: 1 }), spanDigest('a\nc\n', { top: 0, footer: 1 }));
});
