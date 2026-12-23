// Cross-harness /btw boundary tests across Antigravity, Claude Code, Codex, and Controller:
// long scrollable replies, tool-calling side questions, wrapped questions/footers, repetitive lines,
// dynamic viewport heights, retry-from-top, API errors, approval dialogs, and mid-flight cancellation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseAgyBtw } from '../src/agy/screen';
import { btwLines, btwScrollShift, readBtw } from '../src/core/btw-screen';
import { btwText } from '../src/shared/btw';
import { performBtwStep } from '../src/backend/native-btw';
import type { TurnDriver } from '../src/backend/native-turn-controls';
import { codexSideDialog, parseSideAnswer, sideAnswerScript, sideMarkScript } from '../src/codex/side';
import { Controller } from '../src/main/controller';
import { WorkspaceStore } from '../src/main/store';
import type { Backend, ReadResult } from '../src/backend';
import { isolateTmux } from './helpers/private-tmux';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { AgyBackend } from '../src/agy/backend';
import { agyRead } from '../src/agy/adapter';
import type { Workspace } from '../src/shared/types';
import { startGateway } from '../scripts/agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from '../scripts/agy-matrix/sandbox.mjs';
import { call } from '../scripts/codex-matrix/fake-codex.mjs';
import { codexWorld, skipWithoutCodex } from './helpers/codex-sandbox';
import { harness, started } from './helpers/codex-commands';

const agy = findAgy();
const rule = '─'.repeat(120);

test('agy parseAgyBtw: all footer variants, wrapped questions, scrollable blank preservation, tools, and errors', () => {
  // 1. Short 2nd+ /btw with ←/→ navigate
  const nav = parseAgyBtw([
    ' ┃ /btw second question',
    ' ┃',
    ' ┃   Called 1 tool (1 read_file)',
    ' ┃',
    ' ┃   Short answer.',
    ' ┃ Tab to expand · ←/→ to navigate · Enter/Esc to dismiss',
  ].join('\n'))!;
  assert.equal(nav.complete, true);
  assert.equal(nav.expanded, false);
  assert.equal(nav.truncated, undefined);
  assert.deepEqual(nav.answer, ['Called 1 tool (1 read_file)', '', 'Short answer.']);

  // 2. Truncated collapsed footer
  const trunc = parseAgyBtw([
    ' ┃ /btw long one',
    ' ┃',
    ' ┃   Line 1',
    ' ┃   Line 2',
    ' ┃ ... (truncated) — Tab to expand · ←/→ to navigate · Enter/Esc to dismiss',
  ].join('\n'))!;
  assert.equal(trunc.complete, true);
  assert.equal(trunc.truncated, true);
  assert.equal(trunc.expanded, false);

  // 3. Expanded scrollable footer preserves leading & trailing blank rows inside the exact viewport slice
  const scrolled = parseAgyBtw([
    ' ┃ /btw long one',
    ' ┃',
    ' ┃',
    ' ┃   Line 30',
    ' ┃   Line 31',
    ' ┃',
    ' ┃ ↑/↓ to scroll (29-32 of 100) — Tab to collapse · Enter/Esc to dismiss',
  ].join('\n'))!;
  assert.equal(scrolled.complete, true);
  assert.equal(scrolled.expanded, true);
  assert.deepEqual(scrolled.scroll, { start: 29, end: 32, total: 100 });
  assert.deepEqual(scrolled.answer, ['', 'Line 30', 'Line 31', '']);

  // 4. Multi-line wrapped question stays in question and never leaks into answer
  const wrappedQ = parseAgyBtw([
    ' ┃ /btw first part of a very long question',
    ' ┃ second wrapped row of question',
    ' ┃ end?',
    ' ┃',
    ' ┃   Actual answer row 1.',
    ' ┃   Box drawing ┃ inside answer.',
    ' ┃ Tab to expand · Enter/Esc to dismiss',
  ].join('\n'))!;
  assert.equal(wrappedQ.question, 'first part of a very long question second wrapped row of question end?');
  assert.deepEqual(wrappedQ.answer, ['Actual answer row 1.', 'Box drawing ┃ inside answer.']);

  // 5. Answering / tool-running spinner footer
  const busy = parseAgyBtw([
    ' ┃ /btw inspect files',
    ' ┃',
    ' ┃   ✓ read_file',
    ' ┃',
    ' ┃   Checking...',
    ' ┃ ⣟  Reading file... (Enter/Esc to cancel)',
  ].join('\n'))!;
  assert.equal(busy.answering, true);
  assert.equal(busy.complete, false);

  // 6. Error / empty response footer
  const err = parseAgyBtw([
    ' ┃ /btw fail',
    ' ┃',
    ' ┃ Error: model returned an empty response',
    ' ┃ Press Enter/Esc to dismiss',
  ].join('\n'))!;
  assert.equal(err.complete, true);
  assert.equal(err.error, 'model returned an empty response');
});

test('claude /btw: narrow 80x20 wrapped footer, tight no-blank body, tiny 3-row scroll, dynamic height, uniform lines, and retry Home', async () => {
  // 1. Narrow 80x20 real captured layout (wrapped 2-line footer + no blank line between question and answer)
  const narrow = [
    '▔'.repeat(80),
    '  (+4 earlier /btw)',
    '  /btw q1',
    '  /btw tiny pane long',
    '    START_REPEAT',
    '    Section 1',
    '    ---'.padEnd(79, ' ') + '↓',
    '  ↑/↓ to scroll · tab to browse · c to copy · f to fork · x to clear history ·',
    '  esc to close',
  ].join('\n');
  const parsed = readBtw(narrow)!;
  assert.ok(parsed, 'narrow wrapped footer + tight body recognized');
  assert.deepEqual(parsed.hints, ['scroll', 'browse', 'copy', 'fork', 'clear', 'close']);
  assert.equal(parsed.down, true);
  assert.deepEqual(parsed.rows.map(r => r.text), ['START_REPEAT', 'Section 1', '---']);

  // Helper to build synthetic Claude Code /btw panel with configurable viewport height and offset
  const makePanel = (rows: string[], offset: number, viewRows: number, width = 80, tight = false) => {
    const slice = rows.slice(offset, offset + viewRows).map((r, i, arr) => {
      const arrow = i === 0 && offset > 0 ? '↑' : i === arr.length - 1 && offset + viewRows < rows.length ? '↓' : '';
      const line = `    ${r}`;
      return arrow ? line.padEnd(width - 1, ' ') + arrow : line;
    });
    const footer = width <= 80
      ? ['  ↑/↓ to scroll · tab to browse · c to copy · f to fork · x to clear history ·', '  esc to close']
      : ['  ↑/↓ to scroll · tab to browse · c to copy · f to fork · x to clear history · esc to close'];
    return ['▔'.repeat(width), '  /btw q', ...(tight ? [] : ['']), ...slice, ...(tight ? [] : ['']), ...footer, ''].join('\n');
  };
  const idle = ['● ok', '', rule, '❯ ', rule, ''].join('\n');
  const runRead = async (answerRows: string[], viewHeights: number[], startOffset = 0, width = 80, tight = false) => {
    let offset = startOffset, step = 0;
    const keys: string[] = [];
    const view = () => makePanel(answerRows, offset, viewHeights[Math.min(step, viewHeights.length - 1)], width, tight);
    let cur = view();
    const frame = () => ({ paneId: '%1', panePid: 7, viewport: cur });
    const driver: TurnDriver = {
      frame: async () => frame(),
      pasteForTurn: async () => {},
      keyForTurn: async () => frame(),
      btwKey: async (key, count) => {
        keys.push(count > 1 ? `${key}×${count}` : key);
        if (key === 'home') { offset = 0; cur = view(); }
        else if (key === 'down') {
          step++;
          const h = viewHeights[Math.min(step, viewHeights.length - 1)];
          offset = Math.min(offset + count * 3, Math.max(0, answerRows.length - h));
          cur = view();
        } else if (key === 'close') cur = idle;
        return frame();
      },
    };
    const res = await performBtwStep(driver, '%1', 7, { kind: 'read', question: 'q' });
    return { lines: res.lines?.map(l => btwText([l])) ?? [], keys };
  };

  // 2. Tiny 3-row viewport (1 Down scrolls 3 rows → zero overlap!) on tight narrow pane
  const rows11 = Array.from({ length: 11 }, (_, i) => `R${i + 1}`);
  const tiny = await runRead(rows11, [3], 0, 80, true);
  assert.deepEqual(tiny.lines, rows11);

  // 3. Dynamic viewport height change mid-scroll (10 → 14 → 8 rows)
  const rows40 = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}`);
  const resized = await runRead(rows40, [10, 14, 8, 12], 0, 120, false);
  assert.deepEqual(resized.lines, rows40);

  // 4. Retry starting from already-scrolled panel (offset=12, panel.up=true): jumps Home first!
  const retried = await runRead(rows40, [15], 12, 120, false);
  assert.equal(retried.keys[0], 'home');
  assert.deepEqual(retried.lines, rows40);

  // 5. 60 consecutive identical lines: never stalls or explodes (steps cleanly through uniform window)
  const uniform60 = ['START', '', ...Array.from({ length: 60 }, () => 'same-row'), '', 'END'];
  const uni = await runRead(uniform60, [20], 0, 120, false);
  assert.equal(uni.lines[0], 'START');
  assert.equal(uni.lines.at(-1), 'END');
  const sameCount = uni.lines.filter(l => l === 'same-row').length;
  assert.ok(sameCount >= 58 && sameCount <= 61, `uniform count close to 60 (got ${sameCount})`);

  // 6. btwScrollShift preferSmallest picks largest overlap on bottom edge
  const before = Array(10).fill('same'), after = [...Array(8).fill('same'), '', 'END'];
  assert.equal(btwScrollShift(before, after, 9, false), 9);
  assert.equal(btwScrollShift(before, after, 9, true), 2);
});

test('codex side: approval dialog detection, 256KiB header scan, POSIX ERE, error/aborted/fallback parsing', () => {
  const escScreen = [
    '                                                                               │ Fake title ×                     +  ›',
    '                                                                               │  Would you like to run the following',
    '                                                                               │  command?',
    '                                                                               │  $ touch "$HOME/x"',
    '                                                                               │› 1. Yes, proceed (y)',
    '›                                                                              │  2. No (esc)',
    '  Fake Code · Ready                                                            │  Press enter to confirm or esc to',
    '                                                                               │  cancel',
  ].join('\n');
  const dialog = codexSideDialog(escScreen);
  assert.ok(dialog && dialog.top === 1 && dialog.bottom === 7, JSON.stringify(dialog));
  // Normal side box is NOT a dialog
  assert.equal(codexSideDialog('›                                                                              │› Ask a follow-up question\n'), undefined);
  // Script uses 256KiB header, -newer "$m", baseline skip, and task_started-gated awk (ignores pre-turn forked turn_aborted)
  const main = '01a2a146-732b-7ac1-a07c-0021242e3f72';
  const script = sideAnswerScript(main, '/tmp/m');
  assert.match(script, /head -c 262144/);
  assert.match(script, /-newer "\$m"/);
  assert.match(script, /grep -Fxq "\$x" "\$m"/);
  assert.match(script, /task_started/);
  assert.doesNotMatch(script, /\(\?:/);
  assert.match(sideMarkScript(), /-mmin -10/);
  if (process.platform !== 'win32') {
    const home = path.join(tmpdir(), `lectern-side-awk-${process.pid}-${Date.now()}`);
    const sessions = path.join(home, 'sessions', '2026', '12', '23');
    mkdirSync(sessions, { recursive: true });
    const mark = path.join(home, 'mark');
    writeFileSync(mark, '');
    const rollout = path.join(sessions, 'rollout-2026-12-23T13-00-00-01a2a146-0000-7000-8000-000000000001.jsonl');
    const pre = [
      `{"type":"session_meta","payload":{"thread_source":"tui_side_chat","forked_from_id":"${main}"}}`,
      '{"type":"event_msg","payload":{"type":"turn_aborted","reason":"interrupted"}}',
      '{"type":"event_msg","payload":{"type":"task_started"}}',
    ];
    writeFileSync(rollout, pre.join('\n') + '\n');
    const run = () => execFileSync('/bin/sh', ['-c', sideAnswerScript(main, mark)], { env: { ...process.env, CODEX_HOME: home } }).toString('utf8');
    // Pre-task_started turn_aborted (inherited from a forked parent turn like /review) must NOT trigger aborted
    assert.deepEqual(parseSideAnswer(run()), { file: rollout });
    // Once task_complete arrives after task_started, answer is returned
    writeFileSync(rollout, [...pre, '{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"Side ok"}}'].join('\n') + '\n');
    assert.deepEqual(parseSideAnswer(run()), { file: rollout, answer: 'Side ok' });
    // If turn_aborted occurs AFTER task_started, aborted IS reported
    writeFileSync(rollout, [...pre, '{"type":"event_msg","payload":{"type":"turn_aborted","reason":"interrupted"}}'].join('\n') + '\n');
    assert.deepEqual(parseSideAnswer(run()), { file: rollout, aborted: true });
    void rm(home, { recursive: true, force: true });
  }
  // parseSideAnswer: error, aborted, AgentMessage fallback, empty null
  assert.deepEqual(parseSideAnswer('/r.jsonl\n{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":null,"error":{"message":"500 boom"}}}\n'),
    { file: '/r.jsonl', error: '500 boom' });
  assert.deepEqual(parseSideAnswer('/r.jsonl\n{"type":"event_msg","payload":{"type":"turn_aborted"}}\n'),
    { file: '/r.jsonl', aborted: true });
  assert.deepEqual(parseSideAnswer('/r.jsonl\n{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":null}}\n{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"AgentMessage","content":[{"type":"Text","text":"Fallback text"}]}}}\n'),
    { file: '/r.jsonl', answer: 'Fallback text' });
  assert.deepEqual(parseSideAnswer('/r.jsonl\n{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":null}}\n'),
    { file: '/r.jsonl', answer: null });
});

test('controller: closing btw panel aborts an in-flight agy/codex askBtw and marks it cancelled', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'lectern-btw-abort-'));
  const store = new WorkspaceStore(dir);
  await store.save({ id: 'agy-ws', name: 'Agy', kind: 'local', cwd: '/tmp', agent: 'agy' });
  let aborted = false, startedResolve!: () => void;
  const startedWait = new Promise<void>(r => { startedResolve = r; });
  const backend = {
    async readSession(): Promise<ReadResult> {
      return { session: { id: 's1', title: 'Agy', mapping: 'exact', paneId: '%1', status: 'idle' },
        screen: '', viewport: '', active: true, reset: false, jsonl: Buffer.alloc(0), hasMore: false, panePid: 9, nativeStatus: 'idle' };
    },
    resetRead() {}, async dispose() {},
    async askBtw(_w: unknown, _s: string, _p: string, _pid: number, _q: string, signal?: AbortSignal) {
      startedResolve();
      await new Promise<void>((_res, rej) => {
        signal?.addEventListener('abort', () => { aborted = true; rej(new Error('回答前就关闭了，没有回答。')); }, { once: true });
      });
      return ['never'];
    },
  } as unknown as Backend;
  const controller = new Controller(store, backend);
  try {
    await controller.watchSession('agy-ws', 's1');
    const pending = controller.turnAction('agy-ws', 's1', '%1', 9, { kind: 'btw', question: 'slow tool question' });
    await startedWait;
    assert.equal(controller.currentSnapshot?.btw?.exchanges[0].status, 'answering');
    await controller.turnAction('agy-ws', 's1', '%1', 9, { kind: 'btwClose' });
    await pending;
    assert.equal(aborted, true);
    assert.equal(controller.currentSnapshot?.btw?.exchanges[0].status, 'cancelled');
    assert.equal(controller.currentSnapshot?.btw?.open, false);
  } finally {
    await controller.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('agy live /btw matrix: 100-line scroll, 2nd btw with read_file tool, wrapped question, error, busy main, and abort', { skip: !agy || process.platform === 'win32', timeout: 240_000 }, async () => {
  const long100 = Array.from({ length: 100 }, (_, i) => `AGY_LINE_${String(i + 1).padStart(3, '0')}`).join('\n');
  const plans: Record<string, any[]> = {
    BTWLONG100: [{ text: long100 }],
    BTWTOOL: [
      { text: 'Checking file...', calls: [{ name: 'read_file', args: { Path: '' } }] },
      { text: 'Verified tool output.\n' + Array.from({ length: 35 }, (_, i) => `- Item ${i + 1}`).join('\n') },
    ],
    BTWWQ: [{ text: 'Wrapped question answered.' }],
    BTWERR: [{ status: 400, message: 'Bad request from gateway' }],
    BTWHOLD: [{ chunks: [{ text: 'Working...\n' }, { text: 'Done.\n', gate: 'hold' }] }],
    BTWBUSY: [{ text: 'Busy main answered cleanly.' }],
    BTWABORT: [{ chunks: [{ text: 'Thinking...\n' }, { text: 'Never reached', gate: 'abort' }] }],
  };
  const gateway = await startGateway({ plans });
  const sandbox = agySandbox({ gatewayPort: gateway.port });
  const saved = Object.fromEntries(Object.keys(sandbox.env).map(k => [k, process.env[k]]));
  Object.assign(process.env, sandbox.env);
  const socket = 'agybtwmat';
  const tmux = isolateTmux(socket);
  const transport = new Transport(undefined, {});
  const backend = new AgyBackend(transport, (...args) => ['tmux', '-L', socket, ...args].map(q).join(' '), socket, agy!);
  const folder = sandbox.folder('project');
  const probeFile = path.join(folder.path, 'note.txt');
  writeFileSync(probeFile, 'hello from file\n');
  plans.BTWTOOL[0].calls[0].args.Path = probeFile;
  sandbox.trust([folder.path]);
  const workspace: Workspace = { id: 'agy-mat', name: 'project', kind: 'local', cwd: folder.path, agent: 'agy' };
  const waitIdle = async (id: string) => {
    for (const end = Date.now() + 30_000; Date.now() < end;) {
      const r = await backend.readSession(workspace, id);
      if (r.active && r.nativeStatus === 'idle' && agyRead(r)?.screen.composer?.empty) return r;
      await new Promise(res => setTimeout(res, 150));
    }
    throw new Error('agy idle timeout');
  };
  try {
    const { id, paneId } = await backend.createSession(workspace);
    const { panePid } = await waitIdle(id);

    // 1. 100-line scrollable /btw
    const r100 = await backend.askBtw(workspace, id, paneId!, panePid!, 'BTWLONG100 please');
    assert.equal(r100[0], 'AGY_LINE_001');
    assert.equal(r100.at(-1), 'AGY_LINE_100');
    assert.equal(r100.filter(l => /^AGY_LINE_\d{3}$/.test(l)).length, 100, 'all 100 lines present without loss or duplication');

    // 2. 2nd /btw with read_file tool call + 35-line scrolled answer (tests ←/→ footer + tool + scroll)
    const rTool = await backend.askBtw(workspace, id, paneId!, panePid!, 'BTWTOOL check note.txt');
    assert.ok(rTool.some(l => /Called 1 tool/.test(l)), JSON.stringify(rTool.slice(0, 5)));
    assert.ok(rTool.some(l => /Verified tool output/.test(l)));
    assert.ok(rTool.some(l => /Item 35/.test(l)), `expected Item 35, tail=${JSON.stringify(rTool.slice(-5))}`);

    // 3. Long wrapped question (>130 chars): continuation lines must not leak into answer
    const rWrapped = await backend.askBtw(workspace, id, paneId!, panePid!, 'BTWWQ ' + 'segment-word '.repeat(12) + 'end?');
    assert.deepEqual(rWrapped, ['Wrapped question answered.']);

    // 4. HTTP 400 error: surfaces real error message and cleanly dismisses overlay
    await assert.rejects(backend.askBtw(workspace, id, paneId!, panePid!, 'BTWERR fail'), /Bad request from gateway/);

    // 5. /btw while main turn is running (busy)
    await backend.sendMessage(workspace, id, 'BTWHOLD go');
    for (const end = Date.now() + 10_000; Date.now() < end;) {
      if (agyRead(await backend.readSession(workspace, id))?.screen.busy) break;
      await new Promise(res => setTimeout(res, 150));
    }
    const rBusy = await backend.askBtw(workspace, id, paneId!, panePid!, 'BTWBUSY midturn');
    assert.deepEqual(rBusy, ['Busy main answered cleanly.']);
    gateway.release('hold');
    await waitIdle(id);

    // 6. Abort mid-answer via AbortController cleanly dismisses overlay
    const ac = new AbortController();
    const aborting = backend.askBtw(workspace, id, paneId!, panePid!, 'BTWABORT cancel', ac.signal);
    for (const end = Date.now() + 15_000; Date.now() < end && !gateway.requests.some(r => r.plan === 'BTWABORT');) {
      await new Promise(res => setTimeout(res, 100));
    }
    ac.abort();
    await assert.rejects(aborting);
    await waitIdle(id);
  } finally {
    gateway.release('hold');
    gateway.release('abort');
    await transport.dispose();
    await stopAgyServer(tmux);
    tmux.cleanup();
    sandbox.remove();
    await gateway.close();
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test('codex live /side matrix: long 120-line reply, multi-step tool, API error, approval cancellation, and abort', { skip: skipWithoutCodex || process.platform === 'win32', timeout: 240_000 }, async () => {
  const long120 = Array.from({ length: 120 }, (_, i) => `CX_LINE_${String(i + 1).padStart(3, '0')}`).join('\n');
  const plans = {
    cxlong: [{ text: long120, phase: 'final_answer' as const }],
    cxtool: [
      { text: 'Running command.', phase: 'commentary' as const, calls: [call.shell('echo side-tool-ok')] },
      { text: 'Side tool verified: side-tool-ok.', phase: 'final_answer' as const },
    ],
    cxerr: [{ status: 500, message: 'Codex side boom' }],
    cxesc: [
      { calls: [call.shell('touch "$HOME/side-esc-test"', { sandbox_permissions: 'require_escalated', justification: 'Need outside write' })] },
      { text: 'Should not run.', phase: 'final_answer' as const },
    ],
    cxabort: [{ gate: 'cxabort', text: 'Never returned', phase: 'final_answer' as const }],
  };
  const sandbox = await codexWorld({ tmux: 'cxbtwmat', fake: { plans } });
  const h = harness(sandbox, new Transport(undefined, {}), 'cxbtwmat');
  try {
    const { id } = await started(h, 'hello');

    // 1. Long 120-line /side
    const p1 = await h.idle(id, 'idle 1');
    const rLong = await h.backend.askBtw(h.workspace, id, p1.session.paneId!, p1.panePid!, 'long cx:cxlong');
    assert.equal(rLong.length, 120);
    assert.equal(rLong[0], 'CX_LINE_001');
    assert.equal(rLong.at(-1), 'CX_LINE_120');

    // 2. Multi-step tool /side
    const p2 = await h.idle(id, 'idle 2');
    const rTool = await h.backend.askBtw(h.workspace, id, p2.session.paneId!, p2.panePid!, 'tool cx:cxtool');
    assert.deepEqual(rTool, ['Side tool verified: side-tool-ok.']);

    // 3. API error /side: surfaces error and restores main box cleanly
    const p3 = await h.idle(id, 'idle 3');
    await assert.rejects(h.backend.askBtw(h.workspace, id, p3.session.paneId!, p3.panePid!, 'err cx:cxerr'), /We.?re|Codex side boom|500|error/i);

    // 4. Escalated tool approval in /side: detects dialog, cancels & closes side, restores main box!
    const p4 = await h.idle(id, 'idle 4');
    await assert.rejects(h.backend.askBtw(h.workspace, id, p4.session.paneId!, p4.panePid!, 'esc cx:cxesc'), /审批|approval/i);

    // 5. Mid-flight abort via AbortController closes side and restores main box!
    const p5 = await h.idle(id, 'idle 5');
    const ac = new AbortController();
    const aborting = h.backend.askBtw(h.workspace, id, p5.session.paneId!, p5.panePid!, 'abort cx:cxabort', ac.signal);
    await sandbox.fake.waitFor(req => req.plan === 'cxabort');
    ac.abort();
    await assert.rejects(aborting);
    await h.idle(id, 'idle after abort');
  } finally {
    sandbox.fake.release('cxabort');
    assert.deepEqual(await sandbox.cleanup(), []);
  }
});
