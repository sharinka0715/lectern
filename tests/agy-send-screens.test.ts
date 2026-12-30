// Sending to agy whatever sits by its box. Its feedback survey ("How's the CLI experience so far?") in place of the box:
// AgyBackend dismisses it with 0, one guarded key bound to the pane and the survey's rows, not over and over; a message
// waits for the box it brings back (the survey's real layout was not seen: synthetic screens). Subagents at work listed
// under the box (agy 1.5.27, captured): the box still takes a message. A scripted transport stands for the target.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { AgyBackend, spanDigest } from '../src/agy/backend';
import { parseAgyScreen } from '../src/agy/screen';
import { t as translate } from '../src/shared/i18n';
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
  const state = { screen, keys: [] as string[], commands: [] as string[],
    paste: {} as { rows?: string; frame?: string; delayEcho?: boolean; after?: string; cancel?: AbortController }, pastes: 0,
    submit: {} as { rows?: string; frame?: string; lost?: boolean; after?: string } };
  const run = async (_workspace: Workspace, script: string, options: { tag?: string; input?: string | Buffer } = {}) => {
    const tag = options.tag ?? '';
    state.commands.push(tag);
    let out = '';
    if (tag === 'agy.locate') out = '/home/user/project\0/home/user/project\0tmux 3.4\0Linux\0';
    else if (tag === 'agy.panes') out = paneRow + '\n';
    else if (tag === 'agy.capture') out = state.screen;
    else if (tag === 'agy.dialog_observe' || tag === 'agy.input_observe') out = `${paneRow}\0%7\0${state.screen}`;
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
    } else if (tag === 'agy.paste' || tag === 'agy.keys') {
      const pasting = tag === 'agy.paste', stage = pasting ? state.paste : state.submit;
      const lines = state.screen.replace(/\n+$/u, '').split('\n');
      const box = lines.map(line => /^>\s*$/u.test(line)).lastIndexOf(true);
      lines[box] = `> ${String(options.input)}`;
      const landed = state.paste.after ?? lines.join('\n') + '\n';
      // Run the generated command against a shell function, without a tmux server.
      // The final pane and composer may differ from the ones we just observed.
      const result = spawnSync('sh', ['-c', `
tmux() {
  case "$1" in
    list-panes) printf '%s\\n' ${q(stage.rows ?? paneRow)} ;;
    load-buffer) cat ;;
    delete-buffer) : ;;
    paste-buffer) pasted=yes; printf pasted >&2 ;;
    capture-pane)
      if [ -n "$pasted" ]; then printf '%s' ${q(state.paste.delayEcho ? state.screen : landed)}
      else printf '%s' ${q(stage.frame ?? state.screen)}; fi ;;
    send-keys) printf '%s' "$4" >&2 ;;
    *) exit 71 ;;
  esac
}
${script}`], { encoding: 'utf8', input: options.input });
      assert.equal(result.status, 0, result.stderr);
      if (pasting && result.stderr) {
        assert.equal(result.stderr, 'pasted');
        state.pastes++;
        state.screen = landed;
        state.paste.cancel?.abort();
      } else if (result.stderr) {
        state.keys.push(result.stderr);
        if (result.stderr === 'Enter' && state.submit.after) state.screen = state.submit.after;
        if (result.stderr === 'C-u') state.screen = idle;
      }
      out = !pasting && state.submit.lost ? '' : result.stdout;
    }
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

test('agy survey: a message sent while it covers the box goes once it is dismissed', async t => {
  const { state, backend } = target(() => idle);
  await backend.sendMessage(workspace, session, 'hello after the survey');
  assert.deepEqual(state.keys, ['0', 'Enter']);
  assert.match(state.screen, /^> hello after the survey$/mu);
  // Without the survey (or with it, not dismissed): agy's box is still needed.
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const stuck = target(() => survey, 'lost');
  const blocked = assert.rejects(stuck.backend.sendMessage(workspace, session, 'hello'), /原生输入正在使用|native input is in use/u);
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(5_000);
  await blocked;
  assert.deepEqual(stuck.state.keys, ['0']);
  assert.equal(stuck.state.pastes, 0);
});

test('agy send: subagents at work listed under the box leave it to take a message', async () => {
  // Captured: "  ● Agent(self: Slow Helper) · Fake Model  Generating · 9s" under the box a moment after the main agent's
  // reply to the subagent going idle; the box was not read, and the message refused with "native input in use".
  const lingering = readFileSync(new URL('./fixtures/agy/screens/subagent-lingering.txt', import.meta.url), 'utf8');
  const { state, backend } = target(() => lingering, 'sent', lingering);
  await backend.sendMessage(workspace, session, '/goal GOALX finish');
  assert.deepEqual(state.keys, ['Enter']);
  assert.match(state.screen, /^> \/goal GOALX finish$/mu);
});

test('two SSH hosts with identical tmux IDs and PIDs have independent surveys and retry limits', async () => {
  const { state, backend } = target(() => survey, 'lost');
  const pane = { paneId: '%7', pid: 4242 };
  const hosts = ['one', 'two'].map(id => ({ ...workspace, kind: 'ssh' as const, id, host: id }));
  const skip = (workspace: Workspace) => backend.dismissSurvey(workspace, session, pane);
  await Promise.all([skip(hosts[0]), skip(hosts[0]), skip(hosts[1]), skip(hosts[1])]);
  assert.deepEqual(state.keys, ['0', '0'], 'each host gets its own press, concurrent reads share it');
  await Promise.all(hosts.map(skip));
  assert.deepEqual(state.keys, ['0', '0'], 'neither may repeat an unconfirmed key');
});

test('agy rechecks the pasted draft and live binding in the submit command without another pane query', async () => {
  const stale = [
    { rows: '' }, { rows: paneRow.replace('4242', '4243') }, { rows: paneRow.replace('%7', '%17') },
    { rows: paneRow.replace('lectern-agy-', 'unmanaged-') }, { rows: paneRow.replace(session, session.replace('0f', '1f')) },
    { rows: paneRow.replace('~|agy|', '~|sh|') }, { rows: paneRow.replace('~|0|', '~|1|') },
    { rows: paneRow.replace('%7', '%8') + '\n' + paneRow },
    { frame: survey }, { frame: idle.replace(/^> *$/mu, '> unrelated input') },
  ];
  for (const change of stale) {
    const { state, backend } = target(() => idle, 'sent', idle);
    state.submit = change;
    await assert.rejects(backend.sendMessage(workspace, session, '待发送'));
    assert.deepEqual(state.keys, []);
    assert.equal(state.commands.filter(tag => tag === 'agy.paste').length, 1);
  }
  const { state, backend } = target(() => idle, 'sent', idle);
  state.submit.rows = paneRow.replace(session, session.toUpperCase());
  await backend.sendMessage(workspace, session, '输入校验', true);
  assert.deepEqual(state.keys, ['M-m']);
  assert.ok(!state.commands.includes('agy.panes'));
  assert.equal(state.commands.filter(tag => tag === 'agy.keys').length, 1);
});

test('an unconfirmed agy submit never replays the paste or Enter', async () => {
  const { state, backend } = target(() => idle, 'sent', idle);
  state.submit.lost = true;
  await assert.rejects(backend.sendMessage(workspace, session, 'once'));
  assert.deepEqual(state.keys, ['Enter']);
  assert.equal(state.commands.filter(tag => tag === 'agy.paste').length, 1);
});

test('SSH paste carries its echo back, a slow redraw costs a read but no extra input', async () => {
  const remote = { ...workspace, kind: 'ssh' as const, host: 'fixture' };
  for (const delayEcho of [false, true]) {
    const { state, backend } = target(() => idle, 'sent', idle);
    state.paste.delayEcho = delayEcho;
    await backend.sendMessage(remote, session, '远端输入');
    assert.deepEqual(state.commands.filter(tag => tag !== 'agy.locate'),
      ['agy.input_observe', 'agy.paste', ...delayEcho ? ['agy.capture'] : [], 'agy.keys']);
    assert.equal(state.pastes, 1);
    assert.deepEqual(state.keys, ['Enter']);
  }
  for (const changed of [{ rows: paneRow.replace('4242', '2424') }, { frame: survey }]) {
    const { state, backend } = target(() => idle, 'sent', idle);
    state.paste = changed;
    await assert.rejects(backend.sendMessage(remote, session, 'do not paste'));
    assert.equal(state.pastes, 0);
    assert.deepEqual(state.keys, []);
  }
});

test('a side question waits for its own echo and never submits on timeout', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { state, backend } = target(() => idle, 'sent', idle);
  state.paste.after = idle.replace(/^> *$/mu, '> question');
  const refused = assert.rejects(backend.askBtw(workspace, session, '%7', 4242, 'question'),
    { message: translate('agy.notLanded') });
  for (let i = 0; i < 16; i++) {
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(100);
  }
  await refused;
  assert.deepEqual(state.keys, []);
  assert.equal(state.pastes, 1);
});

test('cancelling a side question only clears the unchanged draft, never an intervening edit', async () => {
  const remote = { ...workspace, kind: 'ssh' as const, host: 'fixture' };
  for (const race of ['own', 'edited', 'spacing', 'folded', 'changed-before-clear']) {
    const { state, backend } = target(() => idle, 'sent', idle);
    const cancel = new AbortController();
    state.paste.cancel = cancel;
    const edited = idle.replace(/^> *$/mu, '> user draft');
    if (race === 'edited') state.paste.after = edited;
    if (race === 'spacing') state.paste.after = idle.replace(/^> *$/mu, '> /btw que stion');
    if (race === 'folded') state.paste.after = idle.replace(/^> *$/mu, '> [Pasted text #2 2640 chars]');
    if (race === 'changed-before-clear') state.submit.frame = edited;
    await assert.rejects(backend.askBtw(remote, session, '%7', 4242, 'question', cancel.signal),
      { message: translate('composer.btwCancelled') });
    assert.deepEqual(state.keys, race === 'own' ? ['C-u'] : []);
    assert.equal(state.pastes, 1);
  }
});

test('a side panel that never opens cannot clear a draft entered after Enter', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  for (const edited of [true, false]) {
    const { state, backend } = target(() => idle, 'sent', idle);
    if (edited) state.submit.after = idle.replace(/^> *$/mu, '> second draft');
    const timeout = assert.rejects(backend.askBtw(workspace, session, '%7', 4242, 'question'),
      { message: translate('agy.btwNotOpened') });
    for (let i = 0; i < 4; i++) {
      await new Promise<void>(resolve => setImmediate(resolve));
      t.mock.timers.tick(16_000);
    }
    await timeout;
    assert.deepEqual(state.keys, edited ? ['Enter'] : ['Enter', 'C-u']);
  }
});

test('a failed image paste only takes back the path it put there', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  for (const edit of ['edited', 'rebound', 'own']) {
    const { state, backend } = target(() => idle, 'sent', idle);
    if (edit === 'edited') state.paste.after = idle.replace(/^> *$/mu, '> another draft');
    if (edit === 'rebound') state.submit.rows = paneRow.replace('4242', '4243');
    const rejected = assert.rejects(backend.sendMessage(workspace, session, 'check @/missing.png'),
      { message: translate('agy.imageNotAttached', { name: 'missing.png' }) });
    for (let i = 0; i < 4; i++) {
      await new Promise<void>(resolve => setImmediate(resolve));
      t.mock.timers.tick(100);
    }
    await rejected;
    assert.deepEqual(state.keys, edit === 'own' ? ['C-u'] : []);
  }
});

test('extra attachments appearing during an image paste stay in the terminal', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const { state, backend } = target(() => idle, 'sent', idle);
  state.paste.after = idle.replace(/^(─+\n> *$)/mu, '  ▸ 📎 2 media attached\n$1');
  assert.equal(parseAgyScreen(state.paste.after).attachments, 2);
  const rejected = assert.rejects(backend.sendMessage(workspace, session, 'check @/only.png'),
    { message: translate('agy.imageNotAttached', { name: 'only.png' }) });
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(100);
  await rejected;
  assert.equal(state.pastes, 1);
  assert.deepEqual(state.keys, []);
  assert.ok(!state.commands.includes('agy.escape_twice'));
});

test('agy retries paste and Enter when streaming output or startup hints shift the box without changing its draft', async () => {
  const shiftedIdle = `Withdraw turn starts.\n\n${idle.replace(/^> *$/mu, '> Auto mode: press shift+tab (shift+tab to cycle)')}`;
  const shiftedLanded = `More streamed output.\n\n${idle.replace(/^> *$/mu, '> 队列消息')}`;
  const { state, backend } = target(() => idle, 'sent', idle);
  state.paste.frame = shiftedIdle;
  state.submit.frame = shiftedLanded;
  await backend.sendMessage(workspace, session, '队列消息');
  assert.equal(state.pastes, 1);
  assert.deepEqual(state.keys, ['Enter']);
  assert.equal(state.commands.filter(tag => tag === 'agy.paste').length, 2);
  assert.equal(state.commands.filter(tag => tag === 'agy.keys').length, 2);
});
