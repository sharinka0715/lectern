// Codex CLI 0.177.3's screens for its commands (sandbox samples in fixtures/codex/screens, placeholder paths): the rewind
// browser's selection, the restored prompt, a steer it refuses; the `/` list's focus; the side conversation; the goal
// indicator; the worktree choice and the lock screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseCodexScreen } from '../src/codex/screen';
import { codexRewindable, promptRestored, selectedPrompt, selectionIs, steerRefused } from '../src/codex/rewind';
import { commandReady, longCommandLanded, longCommandParts, slashPopupFocus, threadLocked } from '../src/codex/commands';
import { codexSideView, otherThreadView, parseSideAnswer, sideAnswerScript } from '../src/codex/side';
import { codexGoalIndicator } from '../src/codex/goal';

const screen = (name: string) => readFileSync(path.join(import.meta.dirname, 'fixtures/codex/screens', `${name}.ansi`), 'utf8');
const LONG = 'third long prompt: alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu alpha bravo charlie delta echo foxtrot golf hotel india juliet  END';

test('codex rewind: Esc once arms it, twice browses with the last prompt selected; ← goes earlier; the prompt back in the box', () => {
  assert.equal(parseCodexScreen(screen('rewind-rw-esc1')).hints?.backtrack, 'primed');
  const browse = screen('rewind-rw-browse-initial'), parsed = parseCodexScreen(browse);
  assert.equal(parsed.hints?.backtrack, 'browsing');
  assert.deepEqual(selectedPrompt(browse, parsed), { text: 'fourth prompt', top: false });
  const long = screen('rewind-rw-browse-left1');
  assert.ok(selectionIs(selectedPrompt(long, parseCodexScreen(long)), LONG), JSON.stringify(selectedPrompt(long, parseCodexScreen(long))));
  const multi = screen('rewind-rw-browse-left2');
  assert.deepEqual(selectedPrompt(multi, parseCodexScreen(multi))?.text, 'second line one\nsecond line two\nsecond line three');
  assert.ok(!selectionIs(selectedPrompt(multi, parseCodexScreen(multi)), 'second line one'));
  const first = screen('rewind-rw-browse-left3');
  assert.ok(selectionIs(selectedPrompt(first, parseCodexScreen(first)), 'first prompt'));
  // Enter: the prompt back in the box, every line; a steer is refused (its text put into the box).
  assert.ok(promptRestored(parseCodexScreen(screen('rewind-rw-reverted-second')), 'second line one\nsecond line two\nsecond line three'));
  assert.ok(steerRefused(screen('rewind-rw-steer-enter')));
  assert.ok(!steerRefused(screen('rewind-rw-reverted-second')));
  // Slash commands are no prompts in Codex's list (a path is).
  assert.deepEqual(codexRewindable(['a', '/goal x', '/compact', '/tmp/x is a path', 'b']), ['a', '/tmp/x is a path', 'b']);
});

test('codex commands on screen: the `/` list focused on the typed name; a long /goal in two pastes; the worktree choice; a locked thread', () => {
  const typed = screen('compact-busy-typed'), parsed = parseCodexScreen(typed);
  assert.equal(slashPopupFocus(typed, parsed), 'compact');
  assert.ok(commandReady(typed, parsed, '/compact'));
  assert.ok(!commandReady(typed, parsed, '/compact now'));
  const objective = 'x'.repeat(1200), parts = longCommandParts(`/goal ${objective}`, true);
  assert.deepEqual(parts, ['/goal ', objective]);
  assert.deepEqual(longCommandParts('/goal short', true), ['/goal short']);
  assert.deepEqual(longCommandParts(`plain ${objective}`, false), [`plain ${objective}`]);
  assert.ok(longCommandLanded({ ...parsed, composer: { ...parsed.composer!, popup: undefined, text: '/goal [Pasted Content 1200 chars]' } }, parts));
  // A /goal of a paragraph (under 1000 characters) wraps over the box's rows: the one pasted all the same (it was refused).
  const wrapped = screen('goal-wrapped-zh'), box = parseCodexScreen(wrapped);
  const goal = `/goal ${'请把整个测试目录里的偶发失败全部找出来，逐个定位根因并修复，修完后跑一遍完整测试确认没有回归，'.repeat(3)} cx:gp`;
  assert.ok(box.composer?.text.includes('\n'), 'read over three rows');
  assert.ok(commandReady(wrapped, box, goal));
  assert.ok(!commandReady(wrapped, box, goal.replace('cx:gp', 'cx:gq')), 'another text is not it');
  assert.ok(!commandReady(wrapped, box, goal.replace(/^\/goal /, '/goa l ')), 'nor another name');
  for (const name of ['rewind-fk-picker', 'rewind-cl-new-picker']) {
    const dialog = parseCodexScreen(screen(name)).dialog;
    assert.match(dialog?.title ?? '', /^Where should the (?:forked|new) conversation run\?$/);
    assert.match(dialog?.options[0]?.label ?? '', /^Use current Git worktree\b/);
    assert.equal(dialog?.options[0]?.focused, true);
  }
  assert.ok(threadLocked(screen('rewind-fk2-resume-locked')));
});

test('codex side conversation on screen: split or whole, its box focused, the archive question; the pane keeps its thread', () => {
  for (const name of ['side-120-done', 'side-80-done', 'side-temp-120-done']) {
    const capture = screen(name), view = codexSideView(capture);
    assert.equal(view.open, true, name);
    assert.ok(view.box !== undefined, `${name}: the side's empty box focused`);
    assert.equal(otherThreadView(capture, parseCodexScreen(capture)), true, name);
  }
  // Focus back on the main thread: open, but no box to press Ctrl+C in; its status line names the main thread again.
  for (const name of ['side-120-ctrl-slash-1', 'side-80-ctrl-slash-1']) assert.deepEqual(codexSideView(screen(name)).box, undefined, name);
  assert.equal(otherThreadView(screen('side-80-ctrl-slash-1'), parseCodexScreen(screen('side-80-ctrl-slash-1'))), false);
  assert.deepEqual(codexSideView(screen('side-120-ctrl-c-dialog')).archive?.focused, false);
  assert.deepEqual(codexSideView(screen('side-120-ctrl-c-archive-selected')).archive?.focused, true);
  // 0.179.0 narrow-screen hint ("Side from main · ...") is still recognized as a side conversation.
  const narrow179 = screen('side-80-done').replace('Side from main thread', 'Side from main');
  assert.equal(codexSideView(narrow179).open, true);
  assert.equal(otherThreadView(narrow179, parseCodexScreen(narrow179)), true);
  const closed = screen('side-120-after-archive');
  assert.deepEqual(codexSideView(closed), { open: false });
  assert.equal(otherThreadView(closed, parseCodexScreen(closed)), false);
  const main = '01a269e5-db8f-79f0-86da-df7a97686d2e';
  assert.match(sideAnswerScript(main, '/tmp/m'), /-newer "\$m"/);
  assert.throws(() => sideAnswerScript('x', '/tmp/m'));
  assert.deepEqual(parseSideAnswer('/s/rollout.jsonl\n{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"two\\nlines"}}\n'), { file: '/s/rollout.jsonl', answer: 'two\nlines' });
  assert.deepEqual(parseSideAnswer('/s/rollout.jsonl\n'), { file: '/s/rollout.jsonl' });
  assert.deepEqual(parseSideAnswer(''), {});
});

test('codex goal indicator: pursued, paused (stalled, out of usage too), achieved (no goal going on)', () => {
  assert.deepEqual(codexGoalIndicator(parseCodexScreen(screen('goal-set-running'))), { indicator: { state: 'active', elapsed: '2s' }, shown: true });
  assert.deepEqual(codexGoalIndicator(parseCodexScreen(screen('goal-paused-idle'))).indicator, { state: 'paused' });
  assert.deepEqual(codexGoalIndicator(parseCodexScreen(screen('goal-blocked'))).indicator, { state: 'paused' });
  assert.deepEqual(codexGoalIndicator(parseCodexScreen(screen('goal-usage-limited'))).indicator, { state: 'paused' });
  assert.deepEqual(codexGoalIndicator(parseCodexScreen(screen('goal-achieved'))), { shown: true });
});
