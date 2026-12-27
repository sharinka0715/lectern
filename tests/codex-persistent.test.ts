// A Persistent turn (gpt-6.3-astra's level; research/config-models.md §4.4) as Lectern reads it: a real Codex CLI 0.177.3
// rollout and screens from a sandbox against the fake (scratch/codex/impl/settings-probe/p4-persistent.mjs: a model
// listing "persistent" and send_message_to_user_async; work, an answer sampled again (end_turn false), clock.sleep, an
// async message with a long sleep, a steer that ends it early, an answer, a sleep stopped with Esc). Also the steers of
// the `main` scenario: listed for a rewind, never chosen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fixtures, project, readAll } from './helpers/codex-fixtures';
import { parseCodexScreen, codexScreenStatus } from '../src/codex/screen';
import { codexScreenAdapter } from '../src/codex/adapter';
import { REPLY_AWK, stopScript } from '../src/codex/backend';
import { quoteShell as q } from '../src/backend/transport';
import { isActiveSidebarSession, sessionSidebarState } from '../src/renderer/sidebar-status';
import { connectionStatus } from '../src/renderer/connection-status';
import { composerPlaceholder } from '../src/renderer/composer-state';
import { shouldTranscriptUpdate } from '../src/renderer/transcript-update';
import { t } from '../src/shared/i18n';

/** These run their command in /bin/sh with awk (the target's shell): Windows has neither as the target does. */
const posix = process.platform === 'win32' && 'POSIX sh and awk';

const scenario = fixtures('persistent'), file = scenario[0];
const messages = project(readAll(scenario, file), file.meta.id);
const screen = (name: string) => readFileSync(new URL(`./fixtures/codex/screens/persistent-${name}.txt`, import.meta.url), 'utf8');

test('persistent: one turn, two prompts (the second a steer); its answers in order, the work before each folded', () => {
  assert.deepEqual(messages.map(message => [message.role, message.role === 'user' ? message.text : message.text.split('\n\n')]), [
    ['user', 'go cx:persist'],
    ['assistant', ['Looking into it.', 'First result: all good.', 'Heads up: still watching.']],
    ['user', 'steer note'],
    ['assistant', ['Noted: steer seen.']]]);
  const [, first, steer, last] = messages;
  // The async message is the user's to read (its AgentMessage, delivery async), no card of the tool that sent it.
  assert.deepEqual(first.tools.map(tool => tool.name), ['Bash', 'Sleep', 'Sleep']);
  assert.equal(first.processes?.length, 2, 'the command before the first answer, the sleeps before the async message');
  assert.equal(steer.steer, true);
  assert.equal(messages[0].steer, undefined);
  // Stopped during its last sleep: interrupted, the time since the steer (not the turn's whole time).
  assert.deepEqual([last.timing?.stopped, last.tools.map(tool => [tool.name, tool.result])], [true, [['Sleep', 'aborted by user after 4.2s']]]);
  assert.ok(last.timing!.wallMs! < 5000, JSON.stringify(last.timing));
});

test('persistent: no busy row after an answer while the turn sleeps; the status line\'s run state says it runs', () => {
  for (const name of ['sleep-after-answer', 'async-sleep', 'sleep-after-steer']) {
    const parsed = parseCodexScreen(screen(name));
    assert.deepEqual([parsed.busy?.source, parsed.statusLine?.runState, parsed.composer?.empty], ['run-state', 'Working', true], name);
    assert.equal(codexScreenStatus(parsed), 'working', name);
    const read = { screen: parsed };
    // Not idle for Lectern: a model switch waits, a message sent now is queued (Tab), the box is no draft.
    assert.equal(codexScreenAdapter.settingsReady(read), false, name);
    assert.equal(codexScreenAdapter.busy(read), true, name);
  }
  const stopped = parseCodexScreen(screen('stopped'));
  assert.deepEqual([stopped.busy, stopped.statusLine?.runState, codexScreenStatus(stopped)], [undefined, 'Ready', 'idle']);
  assert.equal(parseCodexScreen(screen('working')).busy?.source !== undefined, true);
});

test('persistent: the stop finds the turn by the run state too, and still never presses Esc on an idle box', { skip: posix }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lectern-codex-stop-'));
  try {
    const run = (name: string) => {
      const capture = path.join(dir, 'screen.txt'), keys = path.join(dir, 'keys');
      writeFileSync(capture, screen(name)); writeFileSync(keys, '');
      const tmux = (...args: string[]) => args[0] === 'capture-pane' ? `cat ${q(capture)}` : `printf '%s\\n' ${args.slice(1).map(q).join(' ')} >> ${q(keys)}`;
      const out = spawnSync('/bin/sh', ['-c', stopScript(tmux, '%1', 2)], { encoding: 'utf8' }).stdout;
      return [out, readFileSync(keys, 'utf8').trim()];
    };
    assert.deepEqual(run('sleep-after-answer'), ['sent', '-t\n%1\nEscape']);
    assert.deepEqual(run('sleep-after-steer'), ['sent', '-t\n%1\nEscape']);
    assert.deepEqual(run('stopped'), ['idle', '']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('steers in the main scenario: marked, listed in order with the prompts, none chosen for a rewind', () => {
  const main = fixtures('main'), root = main.find(entry => !entry.meta.historyBase && entry.meta.threadSource !== 'subagent')!;
  const users = project(readAll(main, root), root.meta.id).filter(message => message.role === 'user');
  assert.deepEqual(users.filter(message => message.steer).map(message => message.text), ['also check the docs']);
  assert.ok(users.find(message => message.text === 'also check the docs')?.rewindUuid, 'still a row of the list, where Codex has it');
});

test('persistent: unread from an answer the turn goes on after, or an async message, not only at the turn\'s end', { skip: posix }, () => {
  const ends = (bytes: Buffer, after = 0) => spawnSync('/bin/sh', ['-c', `tail -c +${after + 1} | LC_ALL=C awk -v o=${after} -v skip=0 ${q(REPLY_AWK)}`], { input: bytes, encoding: 'utf8' }).stdout.trim();
  const lines = file.bytes.toString('utf8').split('\n'), end = (match: string) => { const at = lines.findIndex(line => line.includes(match)); return Buffer.byteLength(lines.slice(0, at + 1).join('\n')) + 1; };
  // Stopped (turn_aborted, no task_complete): its last answer, after the steer.
  assert.equal(Number(ends(file.bytes)), end('"text":"Noted: steer seen."'));
  // Read up to the async message: that is the newest reply there.
  const cut = file.bytes.subarray(0, end('"delivery":"async"'));
  assert.equal(Number(ends(cut)), cut.length);
  // Commentary and work alone are no reply.
  assert.equal(ends(file.bytes.subarray(0, end('"text":"Looking into it."'))), '-');
});

test('persistent 0.178+: codexScreenAdapter sets steerOnly only while a Persistent turn runs', () => {
  const rule = '─'.repeat(100);
  const sleeping = parseCodexScreen([
    '• Heads up: still watching.', rule, '› Ask Codex to do anything', rule,
    '  Fake Astra · persistent · Working · Context 0% used · Ask for approval · Workspace · Standard',
    '  ← for agents · ? for shortcuts                                                      ∞ Sleeping',
  ].join('\n'));
  const idlePersistent = parseCodexScreen([
    rule, '› Ask Codex to do anything', rule,
    '  Fake Astra · persistent · Ready · Context 0% used · Ask for approval · Workspace · Standard',
    '  ← for agents · ? for shortcuts                                                    ∞ Persistent',
  ].join('\n'));
  const oldSleeping = parseCodexScreen(screen('async-sleep'));
  const sleepingControls = codexScreenAdapter.turnControls({ screen: sleeping }, undefined, { running: true, canStop: true, queued: [] });
  assert.equal(sleepingControls.steerOnly, true);
  assert.equal(sleepingControls.sleeping, true);
  assert.equal(codexScreenAdapter.turnControls({ screen: idlePersistent }, undefined, { running: false, canStop: false, queued: [] }).steerOnly, undefined);
  assert.equal(codexScreenAdapter.turnControls({ screen: idlePersistent }, undefined, { running: false, canStop: false, queued: [] }).sleeping, undefined);
  assert.equal(codexScreenAdapter.turnControls({ screen: oldSleeping }, undefined, { running: true, canStop: true, queued: [] }).steerOnly, undefined);
});

test('persistent sleeping UI: sidebar, breadcrumbs, composer placeholder, and transcript updates distinguish sleeping from replying', () => {
  const base = { id: 's1', title: 'Watch CI', paneId: '%1', mapping: 'exact' as const, status: 'working' as const, sleeping: true };
  const fromDiscovery = sessionSidebarState(base, { agent: 'codex' });
  assert.deepEqual([fromDiscovery.kind, fromDiscovery.dot, fromDiscovery.sleeping, fromDiscovery.label], ['working', 'sleeping', true, t('sidebar.sleeping')]);
  assert.equal(isActiveSidebarSession(fromDiscovery), true, 'sleeping session stays in active priority group');
  const fromSnapshot = sessionSidebarState({ ...base, sleeping: undefined }, {
    agent: 'codex',
    snapshot: { status: 'working', paneId: '%1', navigationStatus: 'working', sleeping: true },
  });
  assert.deepEqual([fromSnapshot.dot, fromSnapshot.sleeping, fromSnapshot.label], ['sleeping', true, t('sidebar.sleeping')]);
  assert.deepEqual(connectionStatus({ navigation: fromSnapshot, status: 'working', sleeping: true, chat: true, workspace: 'local' }),
    { state: 'sleeping', label: 'app.statusSleeping' });
  const placeholder = composerPlaceholder({
    workspace: true, sessionId: true, snapshot: true, paneId: true, canSend: true, inTurn: true, steerOnly: true, sleeping: true,
    terminalLocked: false, draftOccupied: false, settingBusy: false, trustBusy: false, questionBusy: false, rewind: false, busy: false, status: 'working', agent: 'codex',
  });
  assert.equal(placeholder, t('composer.sleepingSteer'));
  const props = { replyDetail: 'compact', showThinkingAsText: false, sleeping: false, sleepDurationMs: undefined };
  assert.equal(shouldTranscriptUpdate(props, { ...props, sleeping: true }), true);
  assert.equal(shouldTranscriptUpdate({ ...props, sleeping: true }, { ...props, sleeping: true, sleepDurationMs: 60_000 }), true);
});
