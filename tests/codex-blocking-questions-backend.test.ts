// A real Codex CLI started by CodexBackend asks with blocking questions only (codex/blocking-questions.ts): the model is
// offered request_user_input and not request_user_input_async, a question in Default mode is Lectern's question card,
// its answer is in the rollout and reaches the model; the catalog copy goes with Codex; with non-blocking questions
// allowed the async tool is back. With the ChatGPT sign-in (fake HTTPS backend) the catalog Codex fetched is the one
// copied: the model list, levels, quota and a level switch as before. Skipped where codex is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { CodexBackend } from '../src/codex/backend';
import { codexRead } from '../src/codex/adapter';
import { MessageDisplay } from '../src/core/message-display';
import type { Workspace } from '../src/shared/types';
import { ASYNC_MODELS, DIALOG_PLANS } from '../scripts/codex-matrix/dialog-plans.mjs';
import { codexWorld, skipWithoutCodex, until } from './helpers/codex-sandbox';
import { dialogWorld } from './helpers/codex-dialogs';

const questionTools = (tools: string[]) => tools.filter(tool => /request_user_input|send_user_message/u.test(tool)).sort();
const copies = (tmp: string) => { const dir = path.join(tmp, `lectern-settings-${process.getuid!()}`); return existsSync(dir) ? readdirSync(dir).filter(name => name.startsWith('codex-catalog-')) : []; };

test('codex: blocking questions only, a Default-mode question answered from its card; async back when allowed', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const w = await dialogWorld('cxblock');
  const reply = (id: string, text: string) => until(async () => { await w.read(id); return w.display.getMessages().some(message => message.role === 'assistant' && message.text.includes(text)) || undefined; }, text, w.timeout);
  try {
    const { id } = await w.backend.createSession(w.workspace);
    w.display = new MessageDisplay(id);
    let ready = await w.idle(id);
    assert.equal(copies(w.world.sandbox.tmp).length, 1, 'the catalog copy while Codex runs');
    await w.backend.sendMessage(w.workspace, id, 'ask me cx:ask1');
    const page = await w.question(id, card => card.options.some(option => option.label === 'Red (Recommended)'), 'the question card in Default mode');
    assert.equal(page.result.nativeWaitingFor, 'input needed');
    const red = page.card.options.find(option => option.label === 'Red (Recommended)')!;
    assert.equal(await w.backend.answerQuestion(w.workspace, id, page.result.session.paneId!, page.result.panePid!, page.card, { kind: 'activate', number: red.number }), true);
    await reply(id, 'You answered:');
    const asked = w.tools().find(tool => tool.name === 'AskUserQuestion')!;
    assert.deepEqual(asked.answers, [{ question: 'Which color do you prefer?', header: 'Color', answer: 'Red (Recommended)' }]);
    const turns = w.world.fake.requests.filter(request => request.kind === 'main' && request.plan === 'ask1');
    for (const request of turns) assert.deepEqual(questionTools(request.tools), ['message_user.request_user_input']);
    assert.match(JSON.stringify(turns.at(-1)!.body.input.at(-1)), /Red \(Recommended\)/u, 'the model got the answer');
    // Codex ends: its copy goes.
    ready = await w.idle(id);
    await w.backend.closeSession(w.workspace, id, ready.session.paneId!, ready.panePid!);
    await until(() => copies(w.world.sandbox.tmp).length === 0 || undefined, 'the copy removed', 15_000);
    // Allowed: Codex as it is, its async tool offered and answered at once.
    w.backend.setAsyncQuestions(true);
    const second = await w.backend.createSession(w.workspace);
    w.display = new MessageDisplay(second.id);
    await w.idle(second.id);
    assert.deepEqual(copies(w.world.sandbox.tmp), []);
    await w.backend.sendMessage(w.workspace, second.id, 'ask async cx:asyncq');
    await reply(second.id, 'Asked: {"accepted":true}');
    const offered = w.world.fake.requests.find(request => request.kind === 'main' && request.plan === 'asyncq')!;
    assert.deepEqual(questionTools(offered.tools), ['message_user.request_user_input', 'request_user_input_async']);
  } finally {
    assert.deepEqual(await w.close(), []);
  }
});

test('codex: the ChatGPT sign-in with the catalog copy keeps its model list, levels and quota', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const world = await codexWorld({ mode: 'chatgpt', tmux: 'cxblocksub', fake: { plans: DIALOG_PLANS, models: ASYNC_MODELS } });
  const transport = new Transport(undefined, {});
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', 'cxblocksub', ...args].map(q).join(' '), world.sandbox.binary);
  const workspace: Workspace = { id: 'codex-cxblocksub', name: 'work', kind: 'local', cwd: world.sandbox.work, agent: 'codex' };
  try {
    const { id } = await backend.createSession(workspace);
    const idle = () => until(async () => { const result = await backend.readSession(workspace, id); const screen = codexRead(result)?.screen;
      return screen?.composer?.empty && !screen.busy && !screen.dialog && screen.statusLine?.weekly ? result : undefined; }, 'an idle box with the quota', 30_000);
    await idle();
    // Codex can draw its status line before it has read its model list: the slug first, then the name the catalog copy
    // gives (a slow CI machine read 'gpt-fake' at the first idle frame). It must come.
    let shown: string | undefined;
    let ready = await until(async () => { const result = await backend.readSession(workspace, id), line = codexRead(result)?.screen.statusLine;
      shown = line?.model;
      return line?.weekly && line.model === 'Fake Model' ? result : undefined; }, 'the model named as the catalog copy names it', 30_000)
      .catch(error => {
        // For a CI log: what Codex shows, what the copy holds and what the fake was asked.
        const staged = copies(world.sandbox.tmp).map(file => { try { return (JSON.parse(readFileSync(path.join(world.sandbox.tmp, `lectern-settings-${process.getuid!()}`, file), 'utf8')).models ?? []).map((model: { slug?: string }) => model.slug).join(','); } catch { return 'unreadable'; } });
        throw new Error(`${error.message}: the status line shows ${shown}; the copies hold [${staged.join(' | ')}]; the fake's other requests: ${world.fake.others.map(record => record.path).join(' ')}`);
      });
    const line = codexRead(ready)!.screen.statusLine!;
    assert.ok(line.fiveHour && line.weekly, 'both quota windows on the status line');
    // The catalog came once, through codex debug models (Codex itself reads the copy).
    assert.equal(world.fake.others.filter(record => /\/models$/u.test(record.path ?? '')).length, 1);
    assert.equal(copies(world.sandbox.tmp).length, 1);
    const catalog = await backend.modelCatalog(workspace);
    assert.deepEqual(catalog.models.map(model => model.value), ['gpt-fake', 'gpt-fake-mini', 'gpt-fake-code']);
    assert.ok(catalog.models[0].efforts.length > 1, 'its levels');
    // A level switch as before (/model … --reasoning=…).
    const other = catalog.models[0].efforts.find(effort => effort !== line.reasoning)!;
    await backend.switchSetting(workspace, id, ready.panePid, 'effort', other, other);
    ready = await until(async () => { const result = await backend.readSession(workspace, id); return codexRead(result)?.screen.statusLine?.reasoning === other ? result : undefined; }, 'the new level', 30_000);
    await backend.sendMessage(workspace, id, 'ask me cx:ask1');
    await until(() => world.fake.requests.some(request => request.kind === 'main' && request.plan === 'ask1') || undefined, 'the request', 30_000);
    const request = world.fake.requests.find(item => item.kind === 'main' && item.plan === 'ask1')!;
    assert.deepEqual(questionTools(request.tools), ['message_user.request_user_input']);
  } finally {
    await transport.dispose();
    assert.deepEqual(await world.cleanup(), []);
  }
});
