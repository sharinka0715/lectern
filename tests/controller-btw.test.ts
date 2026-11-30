import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Backend, ReadResult } from '../src/backend';
import type { BtwStep } from '../src/backend/native-btw';
import { Controller } from '../src/main/controller';
import { WorkspaceStore } from '../src/main/store';
import { btwPresence } from '../src/backend/session-status';
import type { BtwLine } from '../src/shared/btw';

// The controller's side of /btw (btw.ts): it asks, waits for the panel's answer while it polls, reads it
// once shown, and keeps the input box Claude Code's panel holds from other input meanwhile.
const rule = '─'.repeat(120);
const box = (draft = '', busy = false) => [...(busy ? ['✻ Working… (3s · esc to interrupt)', ''] : []), rule, `❯ ${draft}`, rule,
  `  ⏵⏵ auto mode on (shift+tab to cycle)${busy ? ' · esc to interrupt' : ''}`, ''].join('\n');
const panel = (questions: string[], answer: string | 'answering', busy = false) => [...(busy ? ['✻ Working… (3s · esc to interrupt)', ''] : []),
  '▔'.repeat(120), ...questions.map(q => `  /btw ${q}`), '', `    ${answer === 'answering' ? '✻ Answering…' : answer}`, '',
  `  ${answer === 'answering' ? 'Esc to close' : 'c to copy · f to fork · Esc to close'}`, ''].join('\n');
const lines = (text: string): BtwLine[] => [{ indent: 0, runs: [{ text }] }];
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function until<T>(read: () => T, ok: (value: T) => boolean, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end; await delay(20)) { const value = read(); if (ok(value)) return value; }
  throw new Error(`timed out: ${JSON.stringify(read())}`);
}

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), 'lectern-btw-control-'));
  const store = new WorkspaceStore(directory);
  await store.save({ id: 'project', name: 'Side', kind: 'local', cwd: '/tmp' });
  const state = { viewport: box(), nativeStatus: 'idle' as string, waitingFor: undefined as string | undefined };
  const steps: BtwStep[] = [], actions: string[] = [];
  let answer: (step: BtwStep) => Promise<{ lines?: BtwLine[]; gone?: boolean; answering?: boolean }> = async () => ({});
  const read = async (): Promise<ReadResult> => ({ session: { id: 'session', title: 'Side', mapping: 'exact', paneId: '%1', status: 'idle' },
    screen: state.viewport, viewport: state.viewport, active: true, reset: false, jsonl: Buffer.alloc(0), hasMore: false, panePid: 7,
    // As the backend reports it: the panel's own "dialog open" is no dialog (session-status.ts).
    nativeStatus: btwPresence({ status: state.nativeStatus, waitingFor: state.waitingFor } as never, state.viewport)?.status as never,
    nativeWaitingFor: btwPresence({ status: state.nativeStatus, waitingFor: state.waitingFor } as never, state.viewport)?.waitingFor });
  const backend = {
    readSession: read, resetRead() {}, async dispose() {},
    async btwStep(_w: unknown, _s: string, pane: string, pid: number, step: BtwStep) {
      assert.deepEqual([pane, pid], ['%1', 7]);
      steps.push(step);
      return answer(step);
    },
    async turnAction(_w: unknown, _s: string, _p: string, _pid: number, action: { kind: string }) { actions.push(action.kind); },
    async sendMessage() { actions.push('send'); },
  } as unknown as Backend;
  const controller = new Controller(store, backend);
  await controller.watchSession('project', 'session');
  const btw = () => controller.currentSnapshot?.btw;
  return { controller, state, steps, actions, btw, respond: (fn: typeof answer) => { answer = fn; },
    cleanup: async () => { await controller.dispose(); await rm(directory, { recursive: true, force: true }); } };
}

test('a side question is asked, its answer read once Claude Code shows it, and the input box is free again', async () => {
  const f = await fixture();
  try {
    f.respond(async step => {
      if (step.kind === 'ask') f.state.viewport = panel(['why?'], 'answering');
      if (step.kind === 'read') { f.state.viewport = box(); return { lines: lines('Because.') }; }
      return {};
    });
    await f.controller.turnAction('project', 'session', '%1', 7, { kind: 'btw', question: '  why?\n' });
    assert.deepEqual(f.steps, [{ kind: 'ask', question: 'why?' }]);
    assert.deepEqual(f.btw()?.exchanges.map(e => [e.question, e.status]), [['why?', 'answering']]);
    assert.equal(f.btw()?.open, true);
    // Claude Code's panel holds its input box: nothing else goes meanwhile; it is no dialog waiting.
    await assert.rejects(f.controller.sendMessage('project', 'session', 'hello'), /旁问|side question/u);
    await assert.rejects(f.controller.turnAction('project', 'session', '%1', 7, { kind: 'btw', question: 'again' }), /旁问|side question/u);
    f.state.nativeStatus = 'waiting'; f.state.waitingFor = 'dialog open';
    await f.controller.refresh('project', 'session');
    assert.notEqual(f.controller.currentSnapshot?.status, 'waiting');
    // The answer shows: read, the panel closed, the box free.
    f.state.viewport = panel(['why?'], 'Because.');
    await f.controller.refresh('project', 'session');
    await until(f.btw, state => state?.exchanges[0].status === 'done');
    assert.deepEqual(f.steps.map(step => step.kind), ['ask', 'read']);
    assert.deepEqual(f.btw()?.exchanges[0].answer, lines('Because.'));
    f.state.nativeStatus = 'idle'; f.state.waitingFor = undefined;
    await f.controller.refresh('project', 'session');
    await f.controller.sendMessage('project', 'session', 'hello');
    // Closing Lectern's panel only hides it once answered.
    await f.controller.turnAction('project', 'session', '%1', 7, { kind: 'btwClose' });
    assert.deepEqual([f.btw()?.open, f.steps.length], [false, 2]);
    await f.controller.turnAction('project', 'session', '%1', 7, { kind: 'btwOpen' });
    assert.equal(f.btw()?.open, true);
  } finally { await f.cleanup(); }
});

test('a stop closes the side question still answering first; closing the panel drops it; a failed ask stays as failed', async () => {
  const f = await fixture();
  try {
    f.state.viewport = box('', true); f.state.nativeStatus = 'busy';
    f.respond(async step => {
      if (step.kind === 'ask') f.state.viewport = panel([step.question], 'answering', true);
      if (step.kind === 'close') f.state.viewport = box('', true);
      return {};
    });
    await f.controller.refresh('project', 'session');
    await f.controller.turnAction('project', 'session', '%1', 7, { kind: 'btw', question: 'one' });
    await f.controller.refresh('project', 'session');
    // The reply runs on above the panel: it can still be stopped, and the stop closes the panel first.
    assert.equal(f.controller.currentSnapshot?.turnControls?.canStop, true);
    await f.controller.turnAction('project', 'session', '%1', 7, { kind: 'stop' });
    assert.deepEqual([f.steps.map(step => step.kind), f.actions], [['ask', 'close'], ['stop']]);
    assert.equal(f.btw()?.exchanges[0].status, 'cancelled');
    // Closed in Lectern while it answers: Claude Code's panel closes too.
    await f.controller.refresh('project', 'session');
    await f.controller.turnAction('project', 'session', '%1', 7, { kind: 'btw', question: 'two' });
    await f.controller.turnAction('project', 'session', '%1', 7, { kind: 'btwClose' });
    assert.deepEqual([f.steps.map(step => step.kind).slice(-2), f.btw()?.exchanges[1].status, f.btw()?.open], [['ask', 'close'], 'cancelled', false]);
    // Not asked at all: the exchange says why, and nothing is thrown.
    f.respond(async () => { throw new Error('the screen changed'); });
    await f.controller.turnAction('project', 'session', '%1', 7, { kind: 'btw', question: 'three' });
    assert.deepEqual([f.btw()?.exchanges[2].status, f.btw()?.exchanges[2].error], ['failed', 'the screen changed']);
    // Fork and clear need the newest answered one.
    await assert.rejects(f.controller.turnAction('project', 'session', '%1', 7, { kind: 'btwFork' }));
    await assert.rejects(f.controller.turnAction('project', 'session', '%1', 7, { kind: 'btw', question: 7 as never }));
  } finally { await f.cleanup(); }
});

test('a panel opened in the terminal is taken on and read; reading that keeps failing gives up and closes it', async () => {
  const f = await fixture();
  try {
    let reads = 0;
    f.respond(async step => {
      if (step.kind === 'read' && ++reads < 2) throw new Error('changed');
      if (step.kind === 'read') { f.state.viewport = box(); return { lines: lines('From the terminal.') }; }
      return {};
    });
    f.state.viewport = panel(['typed there'], 'From the terminal.');
    await f.controller.refresh('project', 'session');
    await until(() => reads, n => n >= 1);
    await until(() => (f.controller as unknown as { sending: boolean }).sending, sending => !sending);
    await f.controller.refresh('project', 'session');
    await until(f.btw, state => state?.exchanges[0]?.status === 'done');
    assert.deepEqual(f.btw()?.exchanges.map(e => [e.question, e.status, e.native]), [['typed there', 'done', true]]);
    // The newest answer reopened there to browse: left alone.
    f.state.viewport = panel(['typed there'], 'From the terminal.');
    await f.controller.refresh('project', 'session');
    await delay(100);
    assert.equal(f.btw()?.exchanges.length, 1);
    assert.equal(reads, 2);
    // A new one whose reading keeps failing: three tries, then failed and closed.
    f.respond(async step => { if (step.kind === 'read') throw new Error('changed'); if (step.kind === 'close') f.state.viewport = box(); return {}; });
    f.state.viewport = panel(['typed there', 'and another'], 'Unreadable.');
    for (let i = 0; i < 3; i++) {
      await f.controller.refresh('project', 'session');
      await until(() => (f.controller as unknown as { sending: boolean }).sending, sending => !sending);
    }
    await until(f.btw, state => state?.exchanges[1]?.status === 'failed');
    assert.deepEqual(f.steps.map(step => step.kind).slice(-2), ['read', 'close']);
  } finally { await f.cleanup(); }
});
