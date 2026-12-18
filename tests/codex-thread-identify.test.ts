// A live Codex pane Lectern has not bound to its thread yet (no @lectern_codex_thread, no saved alias) whose status
// line cut the thread id with "…" (120 columns, the id the line's last item: Lectern 0.5.3's order): the backend finds
// the thread among the rollout files the pane's own process holds open, binds it, and reads the whole history without
// a message sent. Two such panes in one folder whose ids share the same visible start each get their own; a process
// holding two candidates binds none and says so. The "Codex" here is a process named codex holding the fixture
// rollout open (real tmux, no model, no codex install needed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { CodexBackend } from '../src/codex/backend';
import { PANE_CWD, PANE_SESSION, PANE_THREAD, codexOpenRolloutsScript, parseOpenRollouts, pickOpenThread } from '../src/codex/discovery';
import { parseCodexStatusLine } from '../src/codex/status-line';
import { MessageDisplay } from '../src/core/message-display';
import { t } from '../src/shared/i18n';
import type { Workspace } from '../src/shared/types';
import { isolateTmux } from './helpers/private-tmux';

const FIXTURE = new URL('./fixtures/codex/transcripts/classic/rollout-2026-12-12T08-12-00-01a2694f-167a-7912-9b62-2f5d9cc2d3b6.jsonl', import.meta.url);
const THREAD = '01a2694f-167a-7912-9b62-2f5d9cc2d3b6';
/** Another thread whose id starts the same for the 23 characters the status line shows. */
const TWIN = '01a2694f-167a-7912-9b62-000000000001';
const SHOWN = THREAD.slice(0, 23);
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();

/** Codex 0.177.3's idle screen (the recorded idle-after-reply), its status line one row cut after the thread id's
 * first 23 characters, as Lectern 0.5.3's order (the id last) left it at 120 columns. */
function idleScreen(): string {
  const rows = readFileSync(new URL('./fixtures/codex/screens/idle-after-reply.txt', import.meta.url), 'utf8').replace(/\n$/, '').split('\n');
  const status = rows.findIndex(row => row.includes(' · Ready · '));
  assert.ok(status > 0);
  const cut = `  Fake Model · medium · Ready · Context 3% used · weekly 60% left · Workspace · Standard · ${SHOWN}…`;
  assert.ok(cut.length < 120);
  rows.splice(status, 2, cut);
  return rows.join('\n');
}

test('status line: a thread id the "…" cut short is a prefix, never an id', () => {
  const line = parseCodexStatusLine(`Fake Model · medium · Ready · Workspace · ${SHOWN}…`);
  assert.equal(line.threadId, undefined);
  assert.equal(line.threadIdPrefix, SHOWN);
  assert.equal(parseCodexStatusLine('Fake Model · medium · Ready · 5h 7…').threadIdPrefix, undefined);
  assert.equal(parseCodexStatusLine('Fake Model · medium · 01a2…').threadIdPrefix, undefined, 'less than the first group names nothing');
  assert.equal(parseCodexStatusLine(`Fake Model · ${THREAD} · Workspace ·…`).threadId, THREAD);
});

test('open rollouts: the pane process\'s own thread, never a guess between two', () => {
  const open = parseOpenRollouts([
    `/h/.codex/sessions/2026/12/12/rollout-2026-12-12T08-12-00-${THREAD}.jsonl`,
    `/h/.codex/sessions/2026/12/12/rollout-2026-12-12T08-13-00-${THREAD}_01a2694f-aaaa-7912-9b62-2f5d9cc2d3b6.jsonl`,
    '/h/.codex/log/codex-tui.log', 'socket:[1234]', '/h/.codex/sessions/2026/12/12/rollout-cut.jsonl',
  ].join('\n'));
  assert.deepEqual(open, [THREAD]);
  assert.equal(pickOpenThread(open, SHOWN), THREAD);
  assert.equal(pickOpenThread(open), THREAD, 'with no id on screen, the only file the process holds');
  assert.equal(pickOpenThread([THREAD, TWIN], SHOWN), undefined, 'two ids with the shown start: none');
  assert.equal(pickOpenThread([THREAD, TWIN]), undefined, 'a subagent\'s rollout open too: none without an id');
  assert.equal(pickOpenThread([THREAD, '01a26950-0000-7000-8000-000000000000'], SHOWN), THREAD);
  assert.equal(pickOpenThread([TWIN], SHOWN.replace(/2$/, '3')), undefined, 'a start no open file has: none');
  assert.equal(codexOpenRolloutsScript(0), ':');
});

test('codex: an unbound live pane with a cut thread id reads its whole history from the file its process holds', { skip: !hasTmux && 'tmux missing', timeout: 60_000 }, async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'lt-cxid-')));
  const home = path.join(root, 'codex-home'), work = path.join(root, 'work'), bin = path.join(root, 'bin');
  const day = path.join(home, 'sessions', '2026', '12', '12');
  for (const dir of [day, work, bin]) mkdirSync(dir, { recursive: true });
  const rollout = path.join(day, `rollout-2026-12-12T08-12-00-${THREAD}.jsonl`);
  const twin = path.join(day, `rollout-2026-12-12T08-14-00-${TWIN}.jsonl`);
  const original = readFileSync(FIXTURE, 'utf8');
  writeFileSync(rollout, original);
  writeFileSync(twin, original.replaceAll(THREAD, TWIN).replaceAll('Ready.', 'Twin ready.'));
  // A process named codex (what tmux shows as the pane's command), holding a rollout open as Codex does.
  // Node under the name codex (what tmux shows as the pane's command, as for npm's launcher): it shows the screen and
  // holds the rollouts it is given open, as Codex holds its thread's.
  symlinkSync(process.execPath, path.join(bin, 'codex'));
  const hold = `const fs = require('fs'); process.stdout.write(fs.readFileSync(process.argv[1], 'utf8'));
for (const file of process.argv.slice(2)) fs.openSync(file, 'a'); setInterval(() => {}, 1000);`;
  const screen = path.join(root, 'screen.txt');
  writeFileSync(screen, idleScreen());
  const saved = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  const tmux = isolateTmux('cxident');
  const label = 'cxident';
  const run = (...args: string[]) => execFileSync('tmux', ['-L', label, ...args], { env: process.env }).toString().trim();
  // A session of its own keeps the server up, and a pane that ends stays to say why (the probe lists lectern-codex-* only).
  run('new-session', '-d', '-s', 'keep', ';', 'set-option', '-g', 'remain-on-exit', 'on');
  const pane = (sessionId: string, files: string[]) => {
    const id = run('new-session', '-d', '-P', '-F', '#{pane_id}', '-x', '120', '-y', '40', '-s', `lectern-codex-${sessionId.slice(-6)}`, '-c', work,
      [path.join(bin, 'codex'), '-e', hold, screen, ...files].map(q).join(' '));
    run('set-option', '-p', '-t', id, PANE_SESSION, sessionId, ';', 'set-option', '-p', '-t', id, PANE_CWD, work);
    return id;
  };
  const memory = new Map<string, string>();
  const backend = new CodexBackend(new Transport(undefined, {}), (...args) => ['tmux', '-L', label, ...args].map(q).join(' '), 'codex', undefined,
    { codexConversations: () => memory, saveCodexConversation: async (session, thread) => { if (thread) memory.set(session, thread); else memory.delete(session); } });
  const workspace: Workspace = { id: 'cx-identify', name: 'work', kind: 'local', cwd: work, agent: 'codex' };
  const first = '7f1c2a00-0000-4000-8000-000000000001', second = '7f1c2a00-0000-4000-8000-000000000002', both = '7f1c2a00-0000-4000-8000-000000000003';
  try {
    const firstPane = pane(first, [rollout]), secondPane = pane(second, [twin]);
    const until = async <T>(read: () => Promise<T | undefined>, what: string) => {
      for (let i = 0; i < 50; i++) { const value = await read(); if (value !== undefined) return value; await new Promise(resolve => setTimeout(resolve, 100)); }
      throw new Error(`timed out: ${what}; ${run('list-panes', '-a', '-F', '#{pane_id} #{pane_current_command} dead=#{pane_dead} status=#{pane_dead_status}')}`);
    };
    /** The pane's process is the codex/node one (macOS reports the symlink target `node`) and has drawn its screen. */
    const drawn = (id: string, what: string) => until(async () => /^(?:codex|node)$/.test(run('display-message', '-p', '-t', id, '#{pane_current_command}'))
      && run('capture-pane', '-p', '-t', id).includes('Ask Codex to do anything') || undefined, what);
    await drawn(firstPane, 'the codex process');
    await drawn(secondPane, 'the second codex process');

    // The first read binds the pane by its process's file and reads the four turns at once.
    const display = new MessageDisplay(first);
    const result = await backend.readSession(workspace, first);
    display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
    assert.equal(backend.threadOf(first), THREAD);
    assert.equal(memory.get(first), THREAD, 'the binding is kept for the next start');
    assert.equal(run('show-options', '-p', '-v', '-t', firstPane, PANE_THREAD), THREAD);
    assert.equal(result.session.path, `codex:${THREAD}`);
    assert.equal(result.session.status, 'idle');
    assert.equal(result.session.statusDetail, undefined);
    const lines = original.trim().split('\n').map(line => JSON.parse(line));
    const starts = lines.filter(line => line.payload?.type === 'task_started').length;
    const completes = lines.filter(line => line.payload?.type === 'task_complete');
    assert.equal(starts, 4);
    assert.equal(completes.length, 4);
    const messages = display.getMessages();
    assert.equal(messages.filter(message => message.role === 'user').length, 4, JSON.stringify(messages.map(message => [message.role, message.text.slice(0, 40)])));
    const last = messages.filter(message => message.role === 'assistant' && message.text.trim()).at(-1)!;
    // The last turn is a shell command (`!ls`, no answer): the final answer is the last one task_complete names.
    const answer = completes.map(line => line.payload.last_agent_message).filter(Boolean).at(-1);
    assert.equal(answer, 'Plan updated.');
    assert.equal(last.text.trim(), answer, 'the final answer as the record has it');
    assert.ok(messages.every(message => message.source === 'jsonl' && message.status !== 'streaming'));
    // Read again: nothing new, nothing reset or repeated.
    const again = await backend.readSession(workspace, first);
    display.ingestJsonl(again.jsonl, again.reset);
    assert.equal(again.reset, false);
    assert.deepEqual(display.getMessages().map(message => message.id), messages.map(message => message.id));

    // The other pane in the same folder shows the same 23 characters: it gets its own thread, not the first one's.
    const other = new MessageDisplay(second);
    const otherRead = await backend.readSession(workspace, second);
    other.ingestJsonl(otherRead.jsonl, otherRead.reset, otherRead.reset ? !!otherRead.olderCursor : undefined);
    assert.equal(backend.threadOf(second), TWIN);
    assert.equal(other.getMessages().filter(message => message.role === 'user').length, 4);
    assert.equal(backend.threadOf(first), THREAD);

    // A process holding both: no binding, a status that says the history is not synced, and no reset on every read.
    const bothPane = pane(both, [rollout, twin]);
    await drawn(bothPane, 'the third codex process');
    for (let i = 0; i < 3; i++) {
      const unbound = await backend.readSession(workspace, both);
      assert.equal(unbound.reset, false);
      assert.equal(unbound.jsonl.length, 0);
      assert.equal(unbound.session.status, 'idle');
      assert.equal(unbound.session.statusDetail, t('codex.historyUnlocated'));
    }
    assert.equal(memory.get(both), undefined);
    assert.equal(run('show-options', '-p', '-q', '-v', '-t', bothPane, PANE_THREAD), '');
  } finally {
    tmux.cleanup();
    if (saved === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = saved;
    rmSync(root, { recursive: true, force: true });
  }
});
