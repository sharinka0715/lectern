import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performTurnAction, type NativeTurnAction, type TurnDriver } from '../src/backend/native-turn-controls';
import { queueHintShown, turnComposer } from '../src/core/turn-controls';
import { queuedText, screenText, takenBack } from '../src/core/queued-input';
import { MessageDisplay } from '../src/core/message-display';
import { stripTerminalEscapes } from '../src/core/screen';
import { t } from '../src/shared/i18n';

// Claude Code 2.1.332, 2.1.341 and 2.1.345 in a 120×40 pane (cc-matrix sandbox, loopback fake API, a reply held open):
// messages queued behind it, then Up in the empty box ("Press up to edit queued messages"), then Ctrl+U. The records
// are each case's queue-operation lines (session ID replaced). Probe: scratch probe-queue-withdraw.mjs (2026-12-12).
const VERSIONS = ['2.1.332', '2.1.341', '2.1.345'] as const;
const screen = (version: string, name: string) => readFileSync(new URL(`./fixtures/withdraw-${version}/${name}.ansi`, import.meta.url), 'utf8');
const records = (version: string, name: string) => readFileSync(new URL(`./fixtures/withdraw-${version}/${name}.queue.jsonl`, import.meta.url), 'utf8');
const SESSION = '00000000-0000-4000-8000-00000000000a';
const editor = (view: string) => turnComposer(stripTerminalEscapes(view), view);
/** The contents of a case's enqueue records, in order (what Lectern knows queued before the Up). */
const enqueued = (version: string, name: string) => records(version, name).split('\n').filter(Boolean).map(line => JSON.parse(line))
  .filter(r => r.operation === 'enqueue').map(r => r.content as string | undefined);

test('the input box: the queue hint, a queued ! command, a prompt recalled from the history', () => {
  for (const version of VERSIONS) {
    const queued = editor(screen(version, 'one-queued'))!;
    assert.ok(queued.running && queued.empty && queueHintShown(queued), version);
    assert.equal(queued.queuedShell, undefined);
    const shell = editor(screen(version, 'bang-both-queued'))!;
    assert.ok(queueHintShown(shell) && shell.queuedShell, `${version}: "! echo queued-bang" waits above the plain one`);
    const pulled = editor(screen(version, 'three-after-up'))!;
    // Text in the box: no "esc to interrupt" in the footer, the spinner above still says the reply runs.
    assert.ok(pulled.running && !pulled.empty && !pulled.recall && !queueHintShown(pulled), version);
    assert.equal(pulled.text, 'Queued first ccm:q3a\nQueued second ccm:q3b\nQueued third ccm:q3c');
    for (const name of ['lost-up', 'two-third-up']) assert.ok(editor(screen(version, name))!.recall, `${version} ${name}: "─── History N/N ───"`);
    assert.ok(!queueHintShown(editor(screen(version, 'one-cleared'))), `${version}: empty, nothing queued`);
  }
});

const lines = (version: string, name: string) => records(version, name).split('\n').filter(Boolean);
/** The same records read whole, a line at a time, and from the tail up (the last `tail` lines, then the page before). */
function readings(all: string[], tail = 1) {
  const whole = new MessageDisplay(SESSION); whole.ingestJsonl(all.join('\n') + '\n', true);
  const chunked = new MessageDisplay(SESSION); chunked.ingestJsonl('', true);
  for (const line of all) chunked.ingestJsonl(line + '\n');
  const paged = new MessageDisplay(SESSION);
  paged.ingestJsonl(all.slice(-tail).join('\n') + '\n', true, true);
  paged.prependJsonl(all.slice(0, -tail).join('\n') + '\n', false);
  return { whole, chunked, paged };
}

test('popAll (the native Up) takes the messages out of the queue, however the records are read', () => {
  for (const version of VERSIONS) for (const name of ['one', 'three', 'multi', 'paste', 'compact', 'bang', 'perm', 'lost']) {
    const all = lines(version, name);
    assert.ok(all.length >= 2, `${version} ${name}`);
    for (const [how, display] of Object.entries(readings(all))) assert.deepEqual(display.queuedOriginals(), [], `${version} ${name} read ${how}`);
    // Only the tail read: a popAll whose enqueue is on a page not read yet takes nothing out.
    const tail = new MessageDisplay(SESSION); tail.ingestJsonl(all.slice(-1).join('\n') + '\n', true, true);
    assert.deepEqual(tail.queuedOriginals(), [], `${version} ${name} tail only`);
  }
  // One popAll a message the Up took, in queue order, each naming it as written.
  assert.deepEqual(lines('2.1.345', 'three').map(line => JSON.parse(line).operation), ['enqueue', 'enqueue', 'enqueue', 'popAll', 'popAll', 'popAll']);
});

test('before the Up: the queue as the records say, shown as written (a folded paste unwrapped, a cut-off message whole)', () => {
  for (const version of VERSIONS) for (const name of ['three', 'multi', 'paste']) {
    const before = lines(version, name).filter(line => JSON.parse(line).operation === 'enqueue');
    const texts = enqueued(version, name) as string[];
    for (const [how, display] of Object.entries(readings(before))) {
      assert.deepEqual(display.queuedOriginals(), texts, `${version} ${name} read ${how}`);
      // The screen lists the sent prompt above the queue too, and cuts tall messages ("… +2 lines").
      assert.deepEqual(display.nativeQueue(editor(screen(version, `${name}-queued`))!.queued), texts.map(queuedText), `${version} ${name} ${how}`);
    }
  }
  const paste = enqueued('2.1.345', 'paste') as string[];
  assert.ok(paste[0].startsWith('<pasted_content id="') && !queuedText(paste[0]).includes('pasted_content'));
  assert.equal(queuedText(paste[0]).split('\n').length, 12);
});

test('while /compact runs the records carry no text: a slot keeps a later dequeue in step', () => {
  const at = (operation: string, content?: string) => JSON.stringify({ type: 'queue-operation', operation, timestamp: '2026-12-12T00:00:00.000Z', sessionId: SESSION, ...(content !== undefined && { content }) });
  const all = [at('enqueue'), at('enqueue', 'Typed after compacting'), at('dequeue')];
  for (const [how, display] of Object.entries(readings(all))) assert.deepEqual(display.queuedOriginals(), ['Typed after compacting'], how);
  for (const version of VERSIONS) assert.deepEqual(enqueued(version, 'compact'), [undefined], `${version}: "Queued during compact" kept no content`);
});

type Key = Parameters<TurnDriver['keyForTurn']>[0];
/**
 * A pane that answers each key with the next recorded frame, like the target's guard: a key is refused unsent when the
 * screen is no longer the frame it was chosen from. `after[key]` lists the frames each press of that key leads to.
 */
function pane(start: string, after: Partial<Record<Key, string[]>>, options: { refuse?: Key; between?: string; seen?: string } = {}) {
  let current = start, observed: string | undefined;
  const sent: { key: Key; count: number }[] = [];
  const frame = (viewport: string) => ({ viewport, paneId: '%1', panePid: 7, nativeStatus: editor(viewport) ? 'busy' : 'waiting' });
  const driver: TurnDriver = {
    frame: async () => { observed = current; return frame(current); },
    pasteForTurn: async () => assert.fail('nothing is pasted'),
    keyForTurn: async (key, _footerOnly, observeAfter, count = 1) => {
      if (options.refuse === key) { if (options.between) current = options.between; throw new Error(t('native.screenChangedNoKeys')); }
      if (current !== observed) throw new Error(t('native.screenChangedNoKeys'));
      sent.push({ key, count });
      current = after[key]?.shift() ?? assert.fail(`no recorded frame after ${key}`);
      // `seen`: what the key's own read caught instead (a repaint half done).
      if (observeAfter) { observed = options.seen ?? current; options.seen = undefined; return frame(observed); }
    },
  };
  return { driver, sent };
}
const withdraw = (driver: TurnDriver, expected: readonly string[]) =>
  performTurnAction(driver, '%1', 7, { kind: 'withdrawQueue', expected } satisfies NativeTurnAction);

test('withdraw: one Up takes the queue back, Ctrl+U a row and a line break (two to spare) empties the box, the text as queued', async () => {
  for (const version of VERSIONS) {
    const cases: [string, number][] = [['one', 3], ['three', 3 + 2 + 2], ['paste', 2 + 1 + 2]];
    for (const [name, count] of cases) {
      // (No frame of the pasted case after Ctrl+U: any empty box of a running reply does.)
      const { driver, sent } = pane(screen(version, `${name}-queued`), { pull: [screen(version, `${name}-after-up`)], erase: [screen(version, name === 'paste' ? 'three-cleared' : `${name}-cleared`)] });
      const queued = enqueued(version, name) as string[];
      assert.deepEqual(await withdraw(driver, queued), { withdrawn: queued.map(queuedText).join('\n') }, `${version} ${name}`);
      assert.deepEqual(sent, [{ key: 'pull', count: 1 }, { key: 'erase', count }], `${version} ${name}`);
    }
    // Soft-wrapped rows and a blank line: 13 rows with text, 13 breaks between the 14 rows (24 were enough by hand).
    const { driver, sent } = pane(screen(version, 'multi-queued'), { pull: [screen(version, 'multi-after-up')], erase: [screen(version, 'three-cleared')] });
    const queued = enqueued(version, 'multi') as string[];
    assert.deepEqual(await withdraw(driver, queued), { withdrawn: queued.join('\n') }, version);
    assert.deepEqual(sent.map(step => step.key), ['pull', 'erase']);
    assert.ok(sent[1].count >= 24 && sent[1].count <= 30, `${version}: ${sent[1].count}`);
  }
});

test('withdraw: a box caught half repainted is read again before anything is taken or erased', async () => {
  for (const version of VERSIONS) {
    const full = screen(version, 'three-after-up'), half = full.split('\n').filter(line => !line.includes('Queued third')).join('\n');
    assert.equal(editor(half)!.text, 'Queued first ccm:q3a\nQueued second ccm:q3b');
    const { driver, sent } = pane(screen(version, 'three-queued'), { pull: [full], erase: [screen(version, 'three-cleared')] }, { seen: half });
    const queued = enqueued(version, 'three') as string[];
    assert.deepEqual(await withdraw(driver, queued), { withdrawn: queued.join('\n') }, version);
    assert.deepEqual(sent, [{ key: 'pull', count: 1 }, { key: 'erase', count: 7 }]);
  }
});

test('withdraw as the reply ends: Up recalls the prompt just sent ("History N/N"), cleared again, reported as already sent', async () => {
  for (const version of VERSIONS) {
    // The hint was still painted when the guard read it (2.1.332 let Up through 10–20 ms after the queue went out).
    const { driver, sent } = pane(screen(version, 'one-queued'), { pull: [screen(version, 'lost-up')], erase: [screen(version, 'lost-cleared')] });
    assert.deepEqual(await withdraw(driver, enqueued(version, 'one') as string[]), { alreadySent: true }, version);
    assert.deepEqual(sent, [{ key: 'pull', count: 1 }, { key: 'erase', count: 3 }]);
    // Repainted first: the guard refuses Up unsent, and the box shows neither the hint nor any text.
    const refused = pane(screen(version, 'one-queued'), {}, { refuse: 'pull', between: screen(version, 'lost-cleared') });
    assert.deepEqual(await withdraw(refused.driver, []), { alreadySent: true }, version);
    assert.deepEqual(refused.sent, []);
    // Gone before the first read: with the records still listing it, it went out; with none, nothing was queued.
    const late = pane(screen(version, 'lost-cleared'), {});
    assert.deepEqual(await withdraw(late.driver, ['Lost race queued ccm:rql']), { alreadySent: true }, version);
    await assert.rejects(withdraw(pane(screen(version, 'lost-cleared'), {}).driver, []), /画面已变化/);
    assert.deepEqual(late.sent, []);
  }
});

test('withdraw refuses before any key: a queued ! command, /compact, a dialog, nothing queued', async () => {
  for (const version of VERSIONS) {
    const refusals: [string, RegExp][] = [['bang-both-queued', /! 命令/], ['compact-queued', /正在压缩对话/], ['perm-dialog', /画面已变化/],
      ['question-dialog', /画面已变化/], ['one-cleared', /画面已变化/], ['three-after-up', /画面已变化/]];
    for (const [name, message] of refusals) {
      const { driver, sent } = pane(screen(version, name), {});
      // (Nothing queued by the records for the empty box: with an entry there it would read as just sent.)
      await assert.rejects(withdraw(driver, name === 'one-cleared' ? [] : ['Queued single message ccm:q1']), message, `${version} ${name}`);
      assert.deepEqual(sent, [], `${version} ${name}: no key`);
    }
  }
});

test('withdraw without the records: the screen when it is the text, else the text stays in the native box', async () => {
  for (const version of VERSIONS) {
    const one = pane(screen(version, 'one-queued'), { pull: [screen(version, 'one-after-up')], erase: [screen(version, 'one-cleared')] });
    assert.deepEqual(await withdraw(one.driver, []), { withdrawn: 'Queued single message ccm:q1' }, version);
    // Folded pastes, and rows wrapped by width: neither can be read back. Nothing erased.
    for (const name of ['paste', 'multi']) {
      const { driver, sent } = pane(screen(version, `${name}-queued`), { pull: [screen(version, `${name}-after-up`)] });
      await assert.rejects(withdraw(driver, ['Something else queued']), /无法核对原文/, `${version} ${name}`);
      assert.deepEqual(sent.map(step => step.key), ['pull'], `${version} ${name}`);
    }
  }
});

test('takenBack: the newest pending messages that read as the box, folded pastes as placeholders; screenText only when exact', () => {
  for (const version of VERSIONS) {
    const three = enqueued(version, 'three') as string[], box = editor(screen(version, 'three-after-up'))!;
    assert.deepEqual(takenBack(box, three), three);
    // An older entry Lectern still counts (its dequeue on a page not read) is left out; a message not in the box fails.
    assert.deepEqual(takenBack(box, ['Stale entry', ...three]), three);
    assert.equal(takenBack(box, three.slice(1)), undefined);
    const paste = enqueued(version, 'paste') as string[];
    assert.deepEqual(takenBack(editor(screen(version, 'paste-after-up'))!, paste), paste);
    assert.equal(screenText(box, 120), three.join('\n'));
    assert.equal(screenText(editor(screen(version, 'multi-after-up'))!, 120), undefined, 'soft-wrapped rows');
    assert.equal(screenText(editor(screen(version, 'paste-after-up'))!, 120), undefined, 'placeholders');
  }
});
