// Sending to agy whatever sits by its box. Its feedback survey ("How's the CLI experience so far?") in place of the box:
// AgyBackend dismisses it with 0, one guarded key bound to the pane and the survey's rows, not over and over; a message
// waits for the box it brings back (the survey's real layout was not seen: synthetic screens). Subagents at work listed
// under the box (agy 1.5.27, captured): the box still takes a message. A scripted transport stands for the target.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AgyBackend, spanDigest } from '../src/agy/backend';
import { parseAgyScreen } from '../src/agy/screen';
import { quoteShell as q, type Transport } from '../src/backend/transport';
import type { Workspace } from '../src/shared/types';

/** The last row of rules as wide as agy's box. */
const lastWide = (lines: string[]) => lines.map(line => /^─{100,}$/u.test(line)).lastIndexOf(true);
const session = '0f3c2a64-5d1e-4c8b-9a7f-2b6e1d0c9a31';
const workspace: Workspace = { id: 'w', name: 'w', kind: 'local', cwd: '/home/user/project', agent: 'agy' };
const idle = readFileSync(new URL('./fixtures/agy/screens/idle-empty.txt', import.meta.url), 'utf8');
const rule = '─'.repeat(120);
/** The idle screen with the survey where the box was. */
const survey = (() => {
  const lines = idle.replace(/\n+$/u, '').split('\n');
  const box = lastWide(lines) - 2;
  return [...lines.slice(0, box), rule, "How's the CLI experience so far? Help us improve:  1 Good · 2 Fine · 3 Bad · 0 Dismiss", rule, ''].join('\n');
})();
const paneRow = ['%7', '4242', '/home/user/project', `lectern-agy-${session.slice(0, 8)}`, 'agy', '0', session, '', '/home/user/project',
  '120', '40', '0', '39', '1', '', '', '', ''].join('|~lectern~|');

/** The target as AgyBackend reaches it: the pane, its screen, and what each key does to it. */
function target(afterKey: () => string, keyAnswer: 'sent' | 'refused' | 'lost' = 'sent', screen = survey) {
  const state = { screen, keys: [] as string[], commands: [] as string[] };
  const run = async (_workspace: Workspace, script: string, options: { tag?: string; input?: string | Buffer } = {}) => {
    const tag = options.tag ?? '';
    state.commands.push(tag);
    let out = '';
    if (tag === 'agy.locate') out = '/home/user/project\0/home/user/project\0tmux 3.4\0Linux\0';
    else if (tag === 'agy.panes') out = paneRow + '\n';
    else if (tag === 'agy.capture') out = state.screen;
    else if (tag === 'agy.dialog_observe') out = `${paneRow}\n${/__LECTERN_AGY_[0-9a-f-]+__/.exec(script)![0]}${state.screen}`;
    else if (tag === 'agy.dialog_key') {
      // Bound to the pane and to the survey's rows as read: the guard's digest is those rows'.
      const span = parseAgyScreen(state.screen).survey!.span;
      assert.ok(script.includes(q(spanDigest(state.screen, span))), 'the key is bound to the survey rows read');
      assert.ok(script.includes(`${q('send-keys')} ${q('-t')} ${q('%7')} ${q('0')}`), '0 to the pane');
      if (keyAnswer === 'refused') out = /LECTERN_AGY_NOT_SENT_[0-9a-f-]+/.exec(script)![0];
      else {
        state.keys.push('0');
        state.screen = afterKey();
        if (keyAnswer === 'sent') out = /LECTERN_AGY_SENT_[0-9a-f-]+/.exec(script)![0] + state.screen;
      }
    } else if (tag === 'agy.paste') {
      const lines = state.screen.replace(/\n+$/u, '').split('\n');
      const box = lines.map(line => /^>\s*$/u.test(line)).lastIndexOf(true);
      lines[box] = `> ${String(options.input)}`;
      state.screen = lines.join('\n') + '\n';
    } else if (tag === 'agy.keys') state.keys.push(script.split(' ').at(-1)!);
    return { stdout: Buffer.from(out), stderr: Buffer.alloc(0), code: 0 };
  };
  return { state, backend: new AgyBackend({ run } as unknown as Transport, (...args) => ['tmux', ...args].map(q).join(' ')) };
}

test('agy survey: 0 dismisses it, bound to the pane and its rows; the box is back', async () => {
  const { state, backend } = target(() => idle);
  assert.equal(await backend.dismissSurvey(workspace, session, { paneId: '%7', pid: 4242 }), true);
  assert.deepEqual(state.keys, ['0']);
  // Gone: nothing more to press.
  assert.equal(await backend.dismissSurvey(workspace, session, { paneId: '%7', pid: 4242 }), false);
  assert.deepEqual(state.keys, ['0']);
  // Another pane or process than the caller's: nothing sent.
  state.screen = survey;
  await assert.rejects(backend.dismissSurvey(workspace, session, { paneId: '%7', pid: 1 }));
  assert.deepEqual(state.keys, ['0']);
});

test('agy survey: a survey that stays gets one more 0, seconds later; an unknown result none', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-10T08:00:00Z') });
  const stays = target(() => survey);
  const pane = { paneId: '%7', pid: 4242 };
  assert.equal(await stays.backend.dismissSurvey(workspace, session, pane), false);
  assert.equal(await stays.backend.dismissSurvey(workspace, session, pane), false, 'not again at once');
  assert.deepEqual(stays.state.keys, ['0']);
  t.mock.timers.tick(5_000);
  assert.equal(await stays.backend.dismissSurvey(workspace, session, pane), false);
  t.mock.timers.tick(60_000);
  assert.equal(await stays.backend.dismissSurvey(workspace, session, pane), false);
  assert.deepEqual(stays.state.keys, ['0', '0'], 'twice at most');
  // The guard refused (the rows changed): nothing went, the next read looks again.
  const refused = target(() => idle, 'refused');
  assert.equal(await refused.backend.dismissSurvey(workspace, session, pane), false);
  t.mock.timers.tick(5_000);
  assert.equal(await refused.backend.dismissSurvey(workspace, session, pane), false);
  assert.deepEqual(refused.state.keys, []);
  assert.equal(refused.state.commands.filter(tag => tag === 'agy.dialog_key').length, 2);
  // The key went but no answer came back: not pressed again while it shows.
  const lost = target(() => survey, 'lost');
  assert.equal(await lost.backend.dismissSurvey(workspace, session, pane), false);
  t.mock.timers.tick(60_000);
  assert.equal(await lost.backend.dismissSurvey(workspace, session, pane), false);
  assert.deepEqual(lost.state.keys, ['0']);
});

test('agy survey: a message sent while it covers the box goes once it is dismissed', async () => {
  const { state, backend } = target(() => idle);
  await backend.sendMessage(workspace, session, 'hello after the survey');
  assert.deepEqual(state.keys, ['0', "'Enter'"]);
  assert.match(state.screen, /^> hello after the survey$/mu);
  // Without the survey (or with it, not dismissed): agy's box is still needed.
  const stuck = target(() => survey, 'lost');
  await assert.rejects(stuck.backend.sendMessage(workspace, session, 'hello'), /原生输入正在使用|native input is in use/u);
  assert.deepEqual(stuck.state.keys, ['0']);
});

test('agy send: subagents at work listed under the box leave it to take a message', async () => {
  // Captured: "  ● Agent(self: Slow Helper) · Fake Model  Generating · 9s" under the box a moment after the main agent's
  // reply to the subagent going idle; the box was not read, and the message refused with "native input in use".
  const lingering = readFileSync(new URL('./fixtures/agy/screens/subagent-lingering.txt', import.meta.url), 'utf8');
  const { state, backend } = target(() => lingering, 'sent', lingering);
  await backend.sendMessage(workspace, session, '/goal GOALX finish');
  assert.deepEqual(state.keys, ["'Enter'"]);
  assert.match(state.screen, /^> \/goal GOALX finish$/mu);
});
