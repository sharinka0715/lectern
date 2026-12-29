// Real Codex CLI in Ultra effort mode (offline sandbox + loopback fake, zero real account/quota):
// 1. Switching medium -> ultra keeps model/effort stable across Codex's ~2.5 s "U L T R A" splash animation;
// 2. /btw (/side) closes the »-prompted side pane cleanly without wedging the session in `unknown`;
// 3. Proactive multi-agent v2 subagent approval surfaces in-chat PermissionCard and completes on approve;
// 4. Declining a subagent approval with guidance steers into busy Main instead of timing out;
// 5. Viewing a v2 subagent (`/root/...`) does not hijack/rebind Main's pane and recovers cleanly on Alt+←.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { CodexBackend } from '../src/codex/backend';
import { codexRead, codexScreenAdapter } from '../src/codex/adapter';
import { MessageDisplay } from '../src/core/message-display';
import type { Workspace } from '../src/shared/types';
import { setLocale } from '../src/shared/i18n';
import { call, lastOutput, modelInfo, MODELS, type PlanStep } from '../scripts/codex-matrix/fake-codex.mjs';
import { codexWorld, skipWithoutCodex, until } from './helpers/codex-sandbox';

setLocale('zh-CN');
const LABEL = 'cxultra';
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const ULTRA_MODEL = modelInfo({
  slug: 'gpt-fake-astra', displayName: 'Fake Astra', contextWindow: 272_000,
  efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], defaultEffort: 'medium', priority: 0, codeMode: true,
  extra: { experimental_supported_tools: ['request_user_input_async', 'send_message_to_user_async', 'clock', 'multi_agent_v2_in_code_mode'] },
});

const ULTRA_PLANS: Record<string, PlanStep[]> = {
  quick: [{ text: 'Ultra quick reply OK.', phase: 'final_answer' }],
  subapprove: [
    { text: 'Delegating escalated task.', phase: 'commentary', calls: [call.spawnV2('builder', 'Run escalated cx:childesc')] },
    { calls: [call.waitV2(30_000)] },
    (ctx: { body?: Record<string, unknown> }) => ({ text: `Subagent finished: ${lastOutput(ctx.body).slice(0, 120)}`, phase: 'final_answer' }),
  ],
  childesc: [
    { calls: [call.execShell('touch "$HOME/ultra-esc-ok"', { sandbox_permissions: 'require_escalated', justification: 'Need outside workspace for ultra test' })] },
    { text: 'Escalated command done.', phase: 'final_answer' },
  ],
  subdecline: [
    { text: 'Delegating another task.', phase: 'commentary', calls: [call.spawnV2('builder2', 'Run escalated cx:childesc')] },
    { calls: [call.waitV2(30_000)] },
    (ctx: { body?: Record<string, unknown> }) => ({
      text: `Main saw guidance: ${JSON.stringify(ctx.body?.input ?? '').includes('skip outside write')}`,
      phase: 'final_answer',
    }),
  ],
  slowsub: [
    { text: 'Starting slow worker.', phase: 'commentary', calls: [call.spawnV2('worker_alpha', 'Slow work cx:childslow')] },
    { calls: [call.waitV2(30_000)] },
    { text: 'Slow worker done.', phase: 'final_answer' },
  ],
  childslow: [{ delayMs: 4000, text: 'Child slow done.', phase: 'final_answer' }],
};

test('codex ultra backend: splash stability, /btw close, subagent approval/decline-guidance, and v2 subagent view safety', { skip: skipWithoutCodex, timeout: 240_000 }, async () => {
  const world = await codexWorld({ tmux: LABEL, fake: { plans: ULTRA_PLANS, models: [ULTRA_MODEL, ...MODELS] } });
  const { sandbox, fake } = world;
  const transport = new Transport(undefined, {});
  const threads = new Map<string, string>();
  const tmux = (...args: string[]) => execFileSync('tmux', ['-L', LABEL, ...args]).toString();
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', LABEL, ...args].map(q).join(' '), sandbox.binary, undefined,
    { codexConversations: () => threads, saveCodexConversation: async (session, thread) => { if (thread) threads.set(session, thread); else threads.delete(session); } });
  const workspace: Workspace = { id: 'codex-ultra', name: 'work', kind: 'local', cwd: sandbox.work, agent: 'codex' };
  let display = new MessageDisplay('');
  const read = async (id: string) => { const r = await backend.readSession(workspace, id); display.ingestJsonl(r.jsonl, r.reset, r.reset ? !!r.olderCursor : undefined); return r; };
  try {
    // 1. Create in medium, switch to ultra, verify status line stays clean across the ~2.5s U L T R A splash
    const created = await backend.createSession(workspace, undefined, { model: ULTRA_MODEL.slug, effort: 'medium' });
    const id = created.id;
    display = new MessageDisplay(id); backend.resetRead(workspace.id, id);
    const ready = await until(async () => { const r = await read(id); return r.active && r.statusLine?.effort === 'medium' ? r : undefined; }, 'medium ready');
    await backend.switchSetting(workspace, id, ready.panePid, 'effort', 'ultra', 'ultra');
    for (let i = 0; i < 6; i++) {
      const r = await read(id);
      assert.doesNotMatch(r.statusLine?.modelId ?? '', /^U\s+L/u, 'U L T R A splash must never overwrite modelId');
      assert.equal(r.statusLine?.effort, 'ultra', 'effort must stay ultra across the splash');
      await delay(250);
    }

    // 2. First prompt + /btw (/side) in ultra mode: side pane closes cleanly, main stays idle and sendable!
    await backend.sendMessage(workspace, id, 'hello cx:quick');
    const afterFirst = await until(async () => {
      const r = await read(id);
      return r.session.status === 'idle' && display.getMessages().some(m => m.role === 'assistant' && m.text.includes('Ultra quick reply OK.')) ? r : undefined;
    }, 'first ultra reply');
    const btw = await backend.askBtw(workspace, id, afterFirst.session.paneId!, afterFirst.panePid!, 'side check cx:quick');
    assert.ok(btw.join('\n').includes('Ultra quick reply OK.'));
    const afterBtw = await until(async () => { const r = await read(id); return r.session.status === 'idle' ? r : undefined; }, 'idle after /btw in ultra', 10_000);
    assert.equal(codexRead(afterBtw)?.screen.composer?.prompt, '»');

    // 3. Proactive subagent needing approval -> PermissionCard surfaces in chat -> approving completes turn
    await backend.sendMessage(workspace, id, 'build cx:subapprove');
    const waiting = await until(async () => {
      const r = await read(id);
      const card = codexRead(r) ? codexScreenAdapter.dialog(codexRead(r)!) : undefined;
      return r.session.status === 'waiting' && card && card.content.some(line => line.includes('/root/builder')) ? { r, card } : undefined;
    }, 'subagent approval card', 20_000);
    assert.match(waiting.card.notice?.[0] ?? '', /子代理/);
    const approved = await backend.answerPermission(workspace, id, waiting.r.session.paneId!, waiting.r.panePid!, waiting.card, { kind: 'choose', number: 1 });
    assert.equal(approved, true);
    await until(async () => {
      const r = await read(id);
      return r.session.status === 'idle' && display.getMessages().some(m => m.role === 'assistant' && m.text.includes('Subagent finished:')) ? r : undefined;
    }, 'turn completes after approving subagent', 20_000);

    // 4. Declining a subagent approval with guidance steers into busy Main instead of timing out!
    await backend.sendMessage(workspace, id, 'build2 cx:subdecline');
    const waiting2 = await until(async () => {
      const r = await read(id);
      const card = codexRead(r) ? codexScreenAdapter.dialog(codexRead(r)!) : undefined;
      return r.session.status === 'waiting' && card && card.content.some(line => line.includes('/root/builder2')) ? { r, card } : undefined;
    }, 'second subagent approval card', 20_000);
    const t0 = Date.now();
    await backend.answerPermission(workspace, id, waiting2.r.session.paneId!, waiting2.r.panePid!, waiting2.card, { kind: 'write', number: 3, text: 'skip outside write' });
    assert.ok(Date.now() - t0 < 8000, 'subagent decline guidance must steer promptly without 10 s timeout');
    // Abort or wait for Main turn to settle after receiving steered guidance
    const settled2 = await until(async () => {
      const r = await read(id);
      return r.session.status === 'idle' || fake.requests.some(req => JSON.stringify(req.body?.input ?? '').includes('skip outside write')) ? r : undefined;
    }, 'steered guidance delivered to Main', 15_000);
    if (settled2.session.status !== 'idle') {
      await backend.turnAction(workspace, id, settled2.session.paneId!, settled2.panePid!, { kind: 'stop' });
      await until(async () => { const r = await read(id); return r.session.status === 'idle' ? r : undefined; }, 'idle after stop', 15_000);
    }

    // 5. Switching terminal view to a v2 subagent (/root/worker_alpha) must NOT rebind/disconnect Main!
    await backend.sendMessage(workspace, id, 'slow cx:slowsub');
    const paneId = afterBtw.session.paneId!;
    const mainThread = afterBtw.session.path?.slice('codex:'.length);
    await until(async () => {
      const r = await read(id);
      return r.session.status === 'working' && (codexRead(r)?.display ?? '').includes('/root/worker_alpha') ? r : undefined;
    }, 'worker_alpha started', 15_000);
    tmux('send-keys', '-t', paneId, 'M-Right');
    const subRead = await until(async () => {
      const r = await read(id);
      return (codexRead(r)?.display ?? '').includes('Viewing sub-agent') ? r : undefined;
    }, 'viewing v2 subagent', 10_000);
    assert.equal(subRead.active, true, 'Main session must stay connected while viewing v2 subagent');
    assert.equal(subRead.session.paneId, paneId);
    assert.equal(subRead.session.path, `codex:${mainThread}`, 'Main thread binding must not be replaced by subagent thread');
    await assert.rejects(() => backend.sendMessage(workspace, id, 'should refuse in subagent view'), /原生输入正在使用/);
    // Return to Main via Alt+Left and verify full recovery
    tmux('send-keys', '-t', paneId, 'M-Left');
    await until(async () => {
      const r = await read(id);
      return r.session.status === 'idle' && display.getMessages().some(m => m.role === 'assistant' && m.text.includes('Slow worker done.')) ? r : undefined;
    }, 'Main recovers cleanly after returning from subagent view', 20_000);
  } finally {
    await world.cleanup();
  }
});
