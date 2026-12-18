// Closing Codex's side conversation (side.ts closeCodexSide) on a simulated pane made of real captures (codex 0.177.3,
// 120 columns: the side split, its archive question with "Cancel" or "Archive" focused, the main box back). Keys act on
// Codex at once; the screen may show it only later (a slow machine: the macOS CI runner left the question open, and the
// rename after /side was refused for the box it hid), and a blank side column may come between the box and the question.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { closeCodexSide, codexSideView, type SideKey } from '../src/codex/side';

const screen = (name: string) => readFileSync(path.join(import.meta.dirname, 'fixtures/codex/screens', `${name}.ansi`), 'utf8');
const FRAMES = { side: screen('side-120-done'), cancel: screen('side-120-ctrl-c-dialog'), archive: screen('side-120-ctrl-c-archive-selected'),
  main: screen('side-120-after-archive') };
/** The split with the side's column blank (its box gone, its question not drawn yet). */
const BETWEEN = FRAMES.cancel.split('\n').map(row => row.includes('│') ? `${row.slice(0, row.indexOf('│') + 1)}\x1b[0m` : row).join('\n');
// eslint-disable-next-line no-control-regex
const rows = (frame: string, span: { top: number; footer: number }) => frame.replace(/\x1b\[[0-9;:]*m/g, '').split('\n').slice(span.top, span.footer + 1).map(row => row.trimEnd());

/** The question while Codex still runs the side's turn (its rollout already ended: a slow machine, macOS CI): a longer
 * "This will …" that wraps into the title's row. */
const running = (frame: string) => frame.replace('This will remove it from Side chats.', 'This will stop the running turn and')
  .replace('Archive “Fake title”?', 'remove it from Side chats. Archive');
type State = keyof typeof FRAMES;
function simulated({ lag = 0, between = 0, frames = FRAMES, toggleKey = 'Right' as SideKey } = {}) {
  const FRAMES = frames;
  let clock = 0, state: State = 'side';
  const shows: { at: number; frame: string }[] = [{ at: 0, frame: FRAMES.side }], pressed: SideKey[] = [];
  const shown = () => shows.filter(item => item.at <= clock).at(-1)!.frame;
  const become = (next: State) => { state = next; shows.push({ at: clock + lag + (next === 'cancel' ? between : 0), frame: FRAMES[next] }); };
  return {
    pressed, state: () => state,
    driver: {
      capture: async () => { clock += 20; return shown(); },
      // As keyCommand: refused when the span's rows changed since `frame`; sent, it waits up to 0.8 s for the text to change.
      key: async (frame: string, span: { top: number; footer: number }, key: SideKey) => {
        if (JSON.stringify(rows(frame, span)) !== JSON.stringify(rows(shown(), span))) return false;
        pressed.push(key);
        if (state === 'side' && key === 'C-c') {
          if (between) shows.push({ at: clock + lag, frame: BETWEEN });
          become('cancel');
        } else if ((state === 'cancel' || state === 'archive') && key === toggleKey) become(state === 'cancel' ? 'archive' : 'cancel');
        else if (key === 'Enter' && (state === 'cancel' || state === 'archive')) become(state === 'archive' ? 'main' : 'side');
        const before = rows(shown(), { top: 0, footer: 99 }).join('\n');
        for (let waited = 0; waited < 800 && rows(shown(), { top: 0, footer: 99 }).join('\n') === before; waited += 20) clock += 20;
        return true;
      },
      now: () => clock,
      sleep: async (ms: number) => { clock += ms; },
    },
  };
}

test('codex side close: Ctrl+C, → to Archive, Enter, done once the main box is back', async () => {
  const pane = simulated();
  assert.deepEqual(await closeCodexSide(pane.driver), { closed: true, keys: 3, refused: 0 });
  assert.deepEqual([pane.pressed, pane.state()], [['C-c', 'Right', 'Enter'], 'main']);
});

test('codex side close: a slow redraw is waited for, each key pressed once (→ again on a stale frame went back to Cancel)', async () => {
  for (const lag of [300, 1200, 1900]) {
    const pane = simulated({ lag });
    const result = await closeCodexSide(pane.driver);
    assert.equal(result.closed, true, `lag ${lag}: ${JSON.stringify(result)}`);
    assert.deepEqual([pane.pressed, pane.state()], [['C-c', 'Right', 'Enter'], 'main'], `lag ${lag}`);
  }
});

test('codex side close: a blank side column between its box and the question is no closed side', async () => {
  for (const between of [200, 1500]) {
    const pane = simulated({ between });
    assert.equal((await closeCodexSide(pane.driver)).closed, true, `between ${between}`);
    assert.deepEqual([pane.pressed, pane.state()], [['C-c', 'Right', 'Enter'], 'main'], `between ${between}`);
  }
});

test('codex side close: a side with nothing Lectern may press (its box not empty and focused) stays, no key sent', async () => {
  let clock = 0;
  const pressed: SideKey[] = [];
  const result = await closeCodexSide({ capture: async () => screen('side-120-ctrl-slash-1'), key: async (_frame, _span, key) => { pressed.push(key); return true; },
    now: () => clock, sleep: async ms => { clock += ms; } });
  assert.deepEqual([result.closed, result.keys, pressed], [false, 0, []]);
  assert.ok(clock < 4000, 'given up after about 3 s');
});

test('codex side close: the question asked while Codex still runs the side turn (wrapped, macOS CI) is answered', async () => {
  // As captured on the macOS runner (the side column 40 wide): the question over three rows, then the choices.
  const ci = ['  Worked for <1s • 3:42 PM                                                     │',
    '                                                                               │ This will stop the running turn and',
    '                                                                               │ remove it from Side chats. Archive',
    '› hold me cx:hold                                                              │ “what is this cx:side”?',
    '                                                                               │',
    '                                                                               │  Cancel    Archive'].join('\n');
  assert.deepEqual(codexSideView(ci).archive, { top: 1, bottom: 5, focused: false });
  assert.equal(codexSideView(ci).open, true);
  const frames = { ...FRAMES, cancel: running(FRAMES.cancel), archive: running(FRAMES.archive) };
  assert.notEqual(frames.cancel, FRAMES.cancel, 'the fixture has the question to rewrite');
  const pane = simulated({ frames, lag: 300 });
  assert.equal((await closeCodexSide(pane.driver)).closed, true);
  assert.deepEqual([pane.pressed, pane.state()], [['C-c', 'Right', 'Enter'], 'main']);
});

/** Codex 0.179.0 centered archive popup over the split (the side's empty box still shows below it). */
function centeredArchivePopup(focused: boolean, subtitle = ['This will remove it from Side chats.']) {
  const base = FRAMES.side.split('\n');
  const overlay = [
    '• Wo                  Archive this session?',
    ...subtitle.map(line => `                      ${line}`),
    '',
    `                    ${focused ? '  ' : '› '}1. No, don't archive  Return to the current session`,
    `                    ${focused ? '› ' : '  '}2. Yes, archive       Archive this session now`,
    '',
    '                      enter select · esc back',
  ];
  return [...base.slice(0, 12), ...overlay, ...base.slice(12 + overlay.length)].join('\n');
}

test('codex side close: 0.179.0 centered archive popup (↓ to Yes, archive, Enter; box still visible below)', async () => {
  const frames = { ...FRAMES, cancel: centeredArchivePopup(false), archive: centeredArchivePopup(true) };
  assert.deepEqual(codexSideView(frames.cancel).archive, { top: 12, bottom: 18, focused: false, move: 'Down' });
  assert.deepEqual(codexSideView(frames.archive).archive, { top: 12, bottom: 18, focused: true, move: 'Down' });
  for (const lag of [0, 300, 1200, 1900]) {
    const pane = simulated({ frames, lag, toggleKey: 'Down' });
    const result = await closeCodexSide(pane.driver);
    assert.equal(result.closed, true, `lag ${lag}: ${JSON.stringify(result)}`);
    assert.deepEqual([pane.pressed, pane.state()], [['C-c', 'Down', 'Enter'], 'main'], `lag ${lag}`);
  }
  const wrapped = centeredArchivePopup(false, ['This will stop the running turn and', 'remove it from Side chats.']);
  assert.deepEqual(codexSideView(wrapped).archive, { top: 12, bottom: 19, focused: false, move: 'Down' });
});

test('codex side close: main-session /archive confirmation popup is never mistaken for a side archive', () => {
  const mainIdle = [
    '      Archive this session?',
    '› As  Are you sure? This will archive the current session',
    '',
    '  GP',
    "    › 1. No, don't archive  Return to the current session",
    '      2. Yes, archive       Archive this session now',
    '',
    '      enter select · esc back',
  ].join('\n');
  const mainBusy = mainIdle.replace('Are you sure? This will archive the current session', 'This will stop the current turn and archive the session.');
  assert.equal(codexSideView(mainIdle).archive, undefined);
  assert.equal(codexSideView(mainBusy).archive, undefined);
});
