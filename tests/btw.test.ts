import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { btwLines, btwMainWorking, btwScrollShift, readBtw, showsQuestion } from '../src/core/btw-screen';
import { btwQuestion, btwText } from '../src/shared/btw';
import { performBtwStep } from '../src/backend/native-btw';
import type { TurnDriver } from '../src/backend/native-turn-controls';
import { btwPresence, paneNavigationStatus } from '../src/backend/session-status';
import { addBtw, btwFor, btwPending, btwState, observeBtw, type BtwMemory } from '../src/main/btw-memory';
import { commandPolicy } from '../src/shared/native-commands';

test('a stable side panel shares its immutable snapshot until a visible change', () => {
  const memory: BtwMemory = { pane: '%1', pid: 41, open: false, exchanges: [] };
  const exchange = addBtw(memory, 'question', 'asking');
  const initial = btwState(memory)!;
  memory.failures = 1;
  assert.equal(btwState(memory), initial);
  exchange.status = 'done';
  exchange.answer = [{ indent: 0, runs: [{ text: 'answer' }] }];
  const answered = btwState(memory)!;
  assert.equal(initial.exchanges[0].status, 'asking');
  assert.equal(initial.exchanges[0].answer, undefined);
  assert.equal(btwState(memory), answered);
  memory.open = false;
  assert.equal(btwState(memory)!.open, false);
  memory.busy = 'fork';
  assert.equal(btwState(memory)!.busy, 'fork');
  exchange.forked = true;
  assert.equal(btwState(memory)!.exchanges[0].forked, true);
  assert.equal(answered.exchanges[0].forked, undefined);
  exchange.answer = [{ indent: 1, runs: [{ text: 'revised' }] }];
  assert.equal(btwState(memory)!.exchanges[0].answer?.[0].indent, 1);
  memory.exchanges = [];
  assert.equal(btwState(memory)!.exchanges.length, 0);
});

// Claude Code's /btw panel, 2.1.300–2.1.332, in the matrix sandbox (fake content; capture-pane -e).
const page = (name: string) => readFileSync(new URL(`./fixtures/btw/${name}.txt`, import.meta.url), 'utf8');
const text = (name: string) => { const panel = readBtw(page(name))!; return btwText(btwLines(panel.rows, panel.width)); };

test('the panel reads in every layout: questions, the one shown, its answer or the spinner, the keys offered', () => {
  for (const version of ['2.1.300', '2.1.321', '2.1.326', '2.1.330', '2.1.332', '2.1.341']) {
    const panel = readBtw(page(`${version}-settled`))!;
    assert.deepEqual([panel.questions, panel.selected, panel.answering, panel.width], [['stream please ccm:btws'], 0, false, 120], version);
    assert.equal(panel.indent, version < '2.1.326' ? 4 : version === '2.1.326' ? 3 : 2, version);
    assert.ok(panel.hints.includes('copy') && panel.hints.includes('fork') && panel.hints.at(-1) === 'close', version);
    assert.match(text(`${version}-settled`), /^Streaming side answer: word0 .* word39$/u, `${version}: one line, its wrapping undone`);
  }
  for (const name of ['2.1.330-answering', '2.1.332-answering', '2.1.300-busy-answering', '2.1.326-busy-answering', '2.1.332-busy-answering',
    '2.1.341-answering', '2.1.341-busy-answering']) {
    const panel = readBtw(page(name))!;
    assert.equal(panel.answering, true, name);
    assert.ok(!panel.hints.includes('copy'), name);
  }
  // The reply runs on above the panel; the panel's own spinner is not it.
  assert.deepEqual(['2.1.332-answering', '2.1.332-busy-answering', '2.1.332-busy-settled'].map(name => btwMainWorking(page(name))), [false, true, true]);
  const many = readBtw(page('2.1.332-many'))!;
  assert.deepEqual([many.earlier, many.questions.length, many.selected], [4, 6, 5]);
  // Browsed back: the question not dimmed is the one shown; the newest alone can be forked.
  const browse = readBtw(page('2.1.332-browse'))!;
  assert.deepEqual([browse.selected, browse.hints.includes('fork')], [2, false]);
  assert.ok(showsQuestion(readBtw(page('2.1.332-long-question'))!, 'a long question that wraps ' + Array.from({ length: 30 }, (_, i) => `part${i}`).join(' ') + ' ccm:btwb'));
  assert.equal(text('2.1.332-error'), '(API error: 400 Scripted failure)');
  // 2.1.341: the keys' names in lower case, "tab to browse" for "⇧←/→ to browse".
  assert.deepEqual(readBtw(page('2.1.341-many'))!.hints, ['browse', 'copy', 'fork', 'clear', 'close']);
  assert.deepEqual([readBtw(page('2.1.341-many'))!.earlier, readBtw(page('2.1.341-browse'))!.hints.includes('fork')], [4, false]);
  assert.deepEqual(readBtw(page('2.1.341-long-top'))!.hints, ['scroll', 'browse', 'copy', 'fork', 'clear', 'close']);
  assert.equal(text('2.1.341-error'), '(API error: 400 Scripted failure)');
  assert.deepEqual(['2.1.341-answering', '2.1.341-busy-answering', '2.1.341-busy-settled'].map(name => btwMainWorking(page(name))), [false, true, true]);
  // Not the panel: the input box, a rewind menu.
  assert.equal(readBtw(readFileSync(new URL('./fixtures/rewind-choices/2.1.332-code-confirm.txt', import.meta.url), 'utf8')), undefined);
  assert.equal(readBtw(page('2.1.332-settled').replace(/Esc to close/u, 'Esc to cancel')), undefined);
});

test('an answer keeps Claude Code\'s look; wide characters join without spaces; list items and tables stay apart', () => {
  const top = readBtw(page('2.1.332-long-top'))!, lines = btwLines(top.rows, top.width);
  assert.deepEqual(lines[0].runs, [{ text: 'Heading', bold: true, underline: true }]);
  assert.deepEqual(lines[2].runs.map(run => [run.text, !!run.code, !!run.bold]), [['Side answer A: ', false, false], ['code', true, false], [' and ', false, false], ['bold', false, true], [' and italic.', false, false]]);
  assert.deepEqual(lines[4].runs.map(run => [run.text, run.tone]), [['const', 'blue'], [' a = ', undefined], ['1', 'green'], [';', undefined]]);
  assert.deepEqual([lines[6].indent, lines[6].hang, btwText([lines[6]])], [0, 2, '- Item 1 of the long side answer']);
  assert.deepEqual([lines[15].indent, btwText([lines[15]])], [2, '  Paragraph end 10.']);
  for (const version of ['2.1.326', '2.1.330', '2.1.332']) assert.equal(text(`${version}-cjk`), '中文的旁问回答：' + '这是一段很长的中文内容，用来观察折行。'.repeat(12), version);
  const table = btwLines([{ text: '│ a'.padEnd(116, ' ') + '│', cells: [] }, { text: '├──┼──┤', cells: [] }].map(row => ({ ...row, cells: Array.from(row.text).map(() => ({})) })), 120);
  assert.equal(table.length, 2);
});

test('a long answer is read page by page: the scroll between two reads lines them up', () => {
  const rows = (name: string) => readBtw(page(name))!.rows.map(row => row.text);
  assert.equal(btwScrollShift(rows('2.1.332-long-top'), rows('2.1.332-long-pagedown'), 12), 12);
  assert.equal(btwScrollShift(rows('2.1.332-long-top'), rows('2.1.332-long-down'), 12), 3);
  assert.equal(btwScrollShift(rows('2.1.332-long-top'), rows('2.1.332-long-top'), 12), 0);
  assert.equal(btwScrollShift(rows('2.1.332-long-top'), rows('2.1.332-long-end'), 12), -1);
  // Up to 2.1.321 no arrows: seven Downs from the top.
  assert.equal(btwScrollShift(rows('2.1.300-long-top'), rows('2.1.300-long-down7'), 21), 21);
  const top = readBtw(page('2.1.332-long-top'))!, end = readBtw(page('2.1.332-long-end'))!;
  assert.deepEqual([top.up, top.down, end.up, end.down], [false, true, true, false]);
});

test('/btw is Lectern\'s own: a question of one line, a bare one shows the earlier ones', () => {
  assert.deepEqual(commandPolicy('/btw what now?'), { kind: 'route', name: 'btw', target: 'btw' });
  assert.equal(btwQuestion('/btw  what\n  now? '), 'what now?');
  assert.equal(btwQuestion('/btw'), '');
  // Codex CLI's /side is the same side question.
  assert.equal(btwQuestion('/side  what\n now? '), 'what now?');
  assert.equal(btwQuestion('/btwx'), undefined);
});

test('the panel is no dialog waiting for the user: idle, or working while the reply runs on above it', () => {
  const pane = (status: string, waitingFor?: string) => ({ id: '%1', active: true, dead: false, native: { status, waitingFor } as never });
  assert.equal(paneNavigationStatus(pane('waiting', 'dialog open'), { screen: page('2.1.332-settled') }).status, 'idle');
  assert.equal(paneNavigationStatus(pane('waiting', 'dialog open'), { screen: page('2.1.332-answering') }).status, 'idle');
  assert.equal(paneNavigationStatus(pane('busy'), { screen: page('2.1.332-busy-answering') }).status, 'working');
  // A question behind the panel still waits.
  assert.equal(paneNavigationStatus(pane('waiting', 'input needed'), { screen: page('2.1.332-settled') }).status, 'waiting');
  assert.equal(btwPresence({ status: 'waiting', waitingFor: 'dialog open' } as never, 'no panel here')?.status, 'waiting');
});

/** Claude Code's panel for `question` answered with `answer` rows, scrolled to `offset` (25 rows shown):
 * 2.1.330+, or up to 2.1.321 (`old`: indented two more, a blank row under the border, no scroll arrows). */
function panelView(questions: string[], answer: string[] | 'answering', offset = 0, { old = false, hints: extra = 'c to copy · f to fork · ' } = {}) {
  const width = 120, shown = 25, rows = answer === 'answering' ? ['✻ Answering…'] : answer, pad = old ? '    ' : '  ';
  const visible = rows.slice(offset, offset + shown).map((row, i, all) => {
    const arrow = old ? '' : i === 0 && offset > 0 ? '↑' : i === all.length - 1 && offset + shown < rows.length ? '↓' : '';
    const line = `${pad}  ${row}`;
    return arrow ? line.padEnd(width - 1, ' ') + arrow : line;
  });
  const hints = answer === 'answering' ? 'Esc to close' : `${rows.length > shown && !old ? '↑/↓ to scroll · ' : ''}${questions.length > 1 ? '⇧←/→ to browse · ' : ''}${extra}${questions.length > 1 ? 'x to clear history · ' : ''}Esc to close`;
  return ['● earlier reply', '', '▔'.repeat(width), ...(old ? [''] : []), ...questions.map(q => `${pad}/btw ${q}`), '', ...visible, '', `${pad}${hints}`, ''].join('\n');
}
const idleBox = (draft = '') => ['● earlier reply', '', '─'.repeat(120), `❯ ${draft}`, '─'.repeat(120), '  ⏵⏵ auto mode on (shift+tab to cycle)', ''].join('\n');
function pane(start: string, react: (key: string, count: number, view: string) => string) {
  let view = start;
  const keys: string[] = [];
  const frame = () => ({ paneId: '%1', panePid: 7, viewport: view });
  const driver: TurnDriver = {
    frame: async () => frame(),
    pasteForTurn: async text => { keys.push(`paste:${text}`); view = idleBox(text); },
    keyForTurn: async key => { keys.push(key); view = react(key, 1, view); return frame(); },
    btwKey: async (key, count) => { keys.push(count > 1 ? `${key}×${count}` : key); view = react(key, count, view); return frame(); },
  };
  return { driver, keys, view: () => view };
}

test('asking types /btw and its question and waits for the panel; the answer is read through to its end and the panel closed', async () => {
  const answer = Array.from({ length: 60 }, (_, i) => `- Item ${i + 1}`);
  let offset = 0;
  const asked = pane(idleBox(), key => key === 'submit' ? panelView(['why? ccm:x'], 'answering') : idleBox());
  await performBtwStep(asked.driver, '%1', 7, { kind: 'ask', question: ' why?\n ccm:x' });
  assert.deepEqual(asked.keys, ['paste:/btw why? ccm:x', 'submit']);
  // A prompt a stop put back into Claude Code's box: Lectern's box had the question in its place, so it goes first.
  const restored = pane(idleBox('Work slowly'), key => key === 'clear' ? idleBox() : key === 'submit' ? panelView(['why? ccm:x'], 'answering') : idleBox());
  await performBtwStep(restored.driver, '%1', 7, { kind: 'ask', question: 'why? ccm:x', restored: 'Work slowly' });
  assert.deepEqual(restored.keys, ['clear', 'paste:/btw why? ccm:x', 'submit']);
  await assert.rejects(performBtwStep(pane(idleBox('Something else'), () => idleBox()).driver, '%1', 7, { kind: 'ask', question: 'why?', restored: 'Work slowly' }));
  const reading = pane(panelView(['why? ccm:x'], answer), (key, count) => {
    if (key === 'down') { offset = Math.min(offset + count * 3, answer.length - 25); return panelView(['why? ccm:x'], answer, offset); }
    return key === 'close' ? idleBox() : panelView(['why? ccm:x'], answer, offset);
  });
  const read = await performBtwStep(reading.driver, '%1', 7, { kind: 'read', question: 'why? ccm:x' });
  assert.deepEqual(read.lines?.map(line => btwText([line])), answer);
  assert.deepEqual(reading.keys, ['down×7', 'down×7', 'close']);
  // Still answering: nothing pressed; gone: said so.
  const waiting = pane(panelView(['why? ccm:x'], 'answering'), () => assert.fail('no key'));
  assert.deepEqual(await performBtwStep(waiting.driver, '%1', 7, { kind: 'read', question: 'why? ccm:x' }), { answering: true });
  assert.deepEqual(await performBtwStep(pane(idleBox(), () => idleBox()).driver, '%1', 7, { kind: 'read', question: 'why? ccm:x' }), { gone: true });
  // Closed while it answers: Esc on the hints alone.
  const closing = pane(panelView(['why? ccm:x'], 'answering'), () => idleBox());
  await performBtwStep(closing.driver, '%1', 7, { kind: 'close' });
  assert.deepEqual(closing.keys, ['close']);
});

test('up to 2.1.321 (no scroll arrows) a tall answer is scrolled until it stops moving; while answering only the hints bind Esc', async () => {
  const answer = Array.from({ length: 40 }, (_, i) => `Row ${i + 1}`);
  let offset = 0;
  const view = () => panelView(['old? ccm:o'], answer, offset, { old: true });
  const reading = pane(view(), (key, count) => {
    if (key === 'down') { offset = Math.min(offset + count * 3, answer.length - 25); return view(); }
    return key === 'close' ? idleBox() : view();
  });
  const read = await performBtwStep(reading.driver, '%1', 7, { kind: 'read', question: 'old? ccm:o' });
  assert.deepEqual(read.lines?.map(line => btwText([line])), answer);
  // Seven Downs move 15 rows (to the end), seven more nothing: the end.
  assert.deepEqual(reading.keys, ['down×7', 'down×7', 'close']);
  // A short answer of the same layout: no scrolling tried.
  const short = pane(panelView(['old? ccm:o'], ['Short.'], 0, { old: true }), () => idleBox());
  assert.deepEqual((await performBtwStep(short.driver, '%1', 7, { kind: 'read', question: 'old? ccm:o' })).lines?.map(line => btwText([line])), ['Short.']);
  assert.deepEqual(short.keys, ['close']);
  // Closed while it answers: Esc bound to the hints alone (the spinner turns above them).
  const footers: boolean[] = [];
  const closing = pane(panelView(['why?'], 'answering'), () => idleBox());
  const btwKey = closing.driver.btwKey!;
  closing.driver.btwKey = async (key, count, footerOnly, observe) => { footers.push(footerOnly); return btwKey(key, count, footerOnly, observe); };
  await performBtwStep(closing.driver, '%1', 7, { kind: 'close' });
  assert.deepEqual(footers, [true]);
  // Another question shown than the one waited for: nothing pressed.
  const other = pane(panelView(['something else'], ['An answer.']), () => assert.fail('no key'));
  await assert.rejects(performBtwStep(other.driver, '%1', 7, { kind: 'read', question: 'why?' }));
});

test('clear presses x on the newest answer and closes the panel; one that cannot be forked is closed again unpressed', async () => {
  const typedBare = page('2.1.332-typed-bare');
  const flow = (opened: string, after: (key: string) => string) => {
    let view = idleBox(), typed = false;
    const keys: string[] = [];
    const frame = () => ({ paneId: '%1', panePid: 7, viewport: view });
    const driver: TurnDriver = {
      frame: async () => frame(),
      pasteForTurn: async text => { keys.push(`paste:${text}`); view = typedBare; typed = true; },
      keyForTurn: async key => { keys.push(key); if (typed) view = opened; return frame(); },
      btwKey: async key => { keys.push(key); view = after(key); return frame(); },
    };
    return { driver, keys };
  };
  const clearing = flow(panelView(['older', 'newest'], ['An answer.']), key => key === 'clear' ? panelView(['newest'], ['An answer.']) : idleBox());
  await performBtwStep(clearing.driver, '%1', 7, { kind: 'clear', question: 'newest' });
  assert.deepEqual(clearing.keys, ['paste:/btw', 'submit', 'clear', 'close']);
  // An API error as the answer: Claude Code offers no fork for it.
  const failed = flow(panelView(['older', 'newest'], ['(API error: 400 Scripted failure)'], 0, { hints: 'c to copy · ' }), () => idleBox());
  await assert.rejects(performBtwStep(failed.driver, '%1', 7, { kind: 'fork', question: 'newest' }), /分叉|fork/u);
  assert.deepEqual(failed.keys, ['paste:/btw', 'submit', 'close']);
});

test('fork and clear reopen the panel with a bare /btw, on the newest answer', async () => {
  for (const version of ['2.1.300', '2.1.332']) {
    // Typed /btw shows its completion; Enter reopens the panel on the newest exchange.
    const typedBare = page(`${version}-typed-bare`), reopened = page(`${version}-reopened`);
    const forking = pane(idleBox(), key => key === 'submit' ? reopened : idleBox());
    forking.driver.pasteForTurn = async text => { forking.keys.push(`paste:${text}`); };
    let typed = false;
    const frame = forking.driver.frame;
    forking.driver.frame = async () => typed ? frame() : { paneId: '%1', panePid: 7, viewport: forking.keys.length ? typedBare : idleBox() };
    const submit = forking.driver.keyForTurn;
    forking.driver.keyForTurn = async (key, ...rest) => { typed = true; return submit(key, ...rest); };
    await performBtwStep(forking.driver, '%1', 7, { kind: 'fork', question: 'while busy ccm:btwslow' });
    assert.deepEqual(forking.keys, ['paste:/btw', 'submit', 'fork'], version);
  }
  // Not the newest answer: nothing pressed in it but Esc.
  const reopened = page('2.1.332-reopened');
  const wrong = pane(idleBox(), key => key === 'submit' ? reopened : idleBox());
  wrong.driver.pasteForTurn = async text => { wrong.keys.push(`paste:${text}`); };
  wrong.driver.frame = async () => ({ paneId: '%1', panePid: 7, viewport: wrong.keys.includes('submit') ? (wrong.keys.includes('close') ? idleBox() : reopened) : wrong.keys.length ? page('2.1.332-typed-bare') : idleBox() });
  await assert.rejects(performBtwStep(wrong.driver, '%1', 7, { kind: 'fork', question: 'another question' }));
  assert.deepEqual(wrong.keys, ['paste:/btw', 'submit', 'close']);
  // The typed question carries no completion: Enter submits it.
  assert.equal(readBtw(page('2.1.332-typed-question')), undefined);
});

test('Lectern remembers the side questions of a process; a panel nobody waits for is taken on', () => {
  const memories = new Map<string, BtwMemory>();
  const memory = btwFor(memories, 'k', '%1', 7, true)!;
  const exchange = addBtw(memory, 'why?', 'answering', true);
  assert.equal(btwPending(memory), exchange);
  assert.deepEqual(observeBtw(memory, readBtw(panelView(['why?'], 'answering'))), { exchange, next: 'wait' });
  assert.deepEqual(observeBtw(memory, readBtw(panelView(['why?'], ['Because.']))), { exchange, next: 'read' });
  // Closed in the terminal: two polls without it.
  observeBtw(memory, undefined);
  assert.equal(exchange.status, 'answering');
  observeBtw(memory, undefined);
  assert.equal(exchange.status, 'cancelled');
  const adopted = observeBtw(memory, readBtw(panelView(['why?', 'typed in the terminal'], 'answering')));
  assert.deepEqual([adopted.exchange?.question, adopted.next, memory.exchanges.length], ['typed in the terminal', 'wait', 2]);
  // The newest answer reopened in the terminal (a bare /btw, to browse): left to the user there.
  Object.assign(adopted.exchange!, { status: 'done', native: true });
  assert.deepEqual(observeBtw(memory, readBtw(panelView(['why?', 'typed in the terminal'], ['An answer.']))), { exchange: undefined });
  assert.equal(memory.exchanges.length, 2);
  // Another process: its list is gone, what was read stays.
  Object.assign(exchange, { status: 'done', native: true });
  const again = btwFor(memories, 'k', '%1', 8, false)!;
  assert.deepEqual([again.exchanges[0].native, again.exchanges[1].native], [false, false]);
});
