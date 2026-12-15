// A real Codex CLI started by CodexBackend with non-blocking questions turned off (Settings → Session) asks with blocking
// questions only (codex/blocking-questions.ts): the model is offered request_user_input and not request_user_input_async,
// a question in Default mode is Lectern's question card, its answer is in the rollout and reaches the model; the catalog
// copy goes with Codex; by default (on) the async tool is there, and the blocking one still answers in Default mode. With
// the ChatGPT sign-in (fake HTTPS backend) the catalog Codex fetched is the one copied: the model list, levels, quota and
// a level switch as before. Skipped where codex is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { CodexBackend } from '../src/codex/backend';
import { codexRead } from '../src/codex/adapter';
import { MessageDisplay } from '../src/core/message-display';
import type { Workspace } from '../src/shared/types';
import { ASYNC_MODELS, DIALOG_PLANS } from '../scripts/codex-matrix/dialog-plans.mjs';
import { codexIdle } from '../scripts/codex-matrix/sandbox.mjs';
import { codexWorld, skipWithoutCodex, until } from './helpers/codex-sandbox';
import { dialogWorld } from './helpers/codex-dialogs';

const questionTools = (tools: string[]) => tools.filter(tool => /request_user_input|send_user_message/u.test(tool)).sort();
const copies = (tmp: string) => { const dir = path.join(tmp, `lectern-settings-${process.getuid!()}`); return existsSync(dir) ? readdirSync(dir).filter(name => name.startsWith('codex-catalog-')) : []; };

test('codex: blocking questions only when turned off, a Default-mode question answered from its card; async by default', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const w = await dialogWorld('cxblock');
  w.backend.setAsyncQuestions(false);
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
    // On (the default): Codex as it is, its async tool offered and answered at once.
    w.backend.setAsyncQuestions(true);
    const second = await w.backend.createSession(w.workspace);
    w.display = new MessageDisplay(second.id);
    await w.idle(second.id);
    assert.deepEqual(copies(w.world.sandbox.tmp), []);
    await w.backend.sendMessage(w.workspace, second.id, 'ask async cx:asyncq');
    await reply(second.id, 'Asked: {"accepted":true}');
    const offered = w.world.fake.requests.find(request => request.kind === 'main' && request.plan === 'asyncq')!;
    assert.deepEqual(questionTools(offered.tools), ['message_user.request_user_input', 'request_user_input_async']);
    // The blocking one still answers in Default mode (Lectern starts every Codex with default_mode_request_user_input).
    await w.backend.sendMessage(w.workspace, second.id, 'ask me again cx:ask1');
    const again = await w.question(second.id, card => card.options.some(option => option.label === 'Blue'), 'the question card with async on');
    const blue = again.card.options.find(option => option.label === 'Blue')!;
    assert.equal(await w.backend.answerQuestion(w.workspace, second.id, again.result.session.paneId!, again.result.panePid!, again.card, { kind: 'activate', number: blue.number }), true);
    await until(async () => { await w.read(second.id); return w.display.getMessages().some(message => message.role === 'assistant' && message.text.includes('"answers":["Blue"]')) || undefined; }, 'the answer', w.timeout);
  } finally {
    assert.deepEqual(await w.close(), []);
  }
});

test('codex: the ChatGPT sign-in with the catalog copy keeps its model list, levels and quota', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const world = await codexWorld({ mode: 'chatgpt', tmux: 'cxblocksub', fake: { plans: DIALOG_PLANS, models: ASYNC_MODELS } });
  const transport = new Transport(undefined, {});
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', 'cxblocksub', ...args].map(q).join(' '), world.sandbox.binary);
  backend.setAsyncQuestions(false);
  const workspace: Workspace = { id: 'codex-cxblocksub', name: 'work', kind: 'local', cwd: world.sandbox.work, agent: 'codex' };
  try {
    // Signed in and used before, as a user is: Codex has cached the account's catalog (models_cache.json), which the
    // copy is made from (Codex 0.177.4's debug models gives only the built-in catalog for a ChatGPT sign-in).
    const warm = world.sandbox.start({ name: 'warm' });
    await world.sandbox.waitScreen(codexIdle, { target: warm, what: 'a first Codex run' });
    await until(() => existsSync(path.join(world.sandbox.codexHome, 'models_cache.json')) || undefined, 'the cached catalog');
    world.sandbox.tmux('kill-session', '-t', 'warm');
    const lecternStart = new Date().toISOString();
    const { id } = await backend.createSession(workspace);
    const idle = () => until(async () => { const result = await backend.readSession(workspace, id); const screen = codexRead(result)?.screen;
      return screen?.composer?.empty && !screen.busy && !screen.dialog && screen.statusLine?.weekly ? result : undefined; }, 'an idle box with the quota', 30_000);
    // Codex's TUI names the model from its own model list, which can start empty (its start-up model/list came back so
    // on GitHub's Linux runner: the status line showed the slug, while /model's picker, fetching the list, had every
    // model). The level switch below still works: Lectern opens the picker once when Codex says the model is unknown.
    let ready = await idle();
    const line = codexRead(ready)!.screen.statusLine!;
    assert.ok(line.fiveHour && line.weekly, 'both quota windows on the status line');
    assert.ok(['Fake Model', 'gpt-fake'].includes(line.model ?? ''), line.model);
    const staged = copies(world.sandbox.tmp).map(file => JSON.parse(readFileSync(path.join(world.sandbox.tmp, `lectern-settings-${process.getuid!()}`, file), 'utf8')));
    assert.deepEqual(staged.flatMap(copy => copy.models.map((model: { slug: string; display_name: string }) => [model.slug, model.display_name])),
      [['gpt-fake', 'Fake Model'], ['gpt-fake-mini', 'Fake Mini'], ['gpt-fake-code', 'Fake Code']]);
    // The catalog came to the first run only (the copy is its cache; Codex itself reads the copy): Lectern's run never
    // asks for it. The first run may ask more than once on a slow machine (macOS CI, 2026-12-15: twice), Codex's own.
    const fetches = world.fake.others.filter(record => /\/models$/u.test(record.path ?? '')).map(record => record.at as string);
    const times = JSON.stringify({ lecternStart, fetches });
    assert.ok(fetches.some(at => at < lecternStart), `the first run fetched the catalog: ${times}`);
    assert.deepEqual(fetches.filter(at => at >= lecternStart), [], `Lectern's run reads the copy: ${times}`);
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
  } catch (error) {
    // For a CI log: what Codex's own log (CODEX_HOME/logs_2.sqlite) says of its model list (Linux CI: the TUI never had
    // the account's models; a sandbox's log holds only the fake's traffic).
    try {
      const { DatabaseSync } = await import('node:sqlite');
      const file = path.join(world.sandbox.codexHome, 'logs_2.sqlite');
      const db = new DatabaseSync(file, { readOnly: true });
      const rows = db.prepare(`select level, target, substr(coalesce(feedback_log_body, ''), -360) as body from logs
        where level in ('ERROR', 'WARN') or target like '%model%' or feedback_log_body like '%model%list%' or feedback_log_body like '%catalog%'
        order by id desc limit 40`).all() as { level: string; target: string; body: string }[];
      db.close();
      console.error(`[codex log] ${rows.length} rows, newest first:\n${rows.map(row => `${row.level} ${row.target}: ${row.body}`).join('\n')}`);
    } catch (logError) { console.error('[codex log] unreadable:', String(logError)); }
    const slugs = (file: string) => { try { return (JSON.parse(readFileSync(file, 'utf8')).models ?? []).map((model: { slug?: string }) => model.slug).join(','); } catch (readError) { return `unreadable (${String(readError).slice(0, 80)})`; } };
    const dir = path.join(world.sandbox.tmp, `lectern-settings-${process.getuid!()}`);
    console.error(`[catalog] copies: ${copies(world.sandbox.tmp).map(name => `${name}: ${slugs(path.join(dir, name))}`).join(' | ') || 'none'}; cache: ${slugs(path.join(world.sandbox.codexHome, 'models_cache.json'))}`);
    const login = spawnSync(world.sandbox.binary, ['login', 'status'], { env: process.env, encoding: 'utf8', timeout: 20_000 });
    console.error(`[catalog] codex login status: ${(login.stdout + login.stderr).trim().split('\n')[0]}`);
    // What the TUI itself lists: its screen, then its /model picker (Esc closes it).
    try {
      const tmux = (...args: string[]) => spawnSync('tmux', ['-L', 'cxblocksub', ...args], { encoding: 'utf8' }).stdout ?? '';
      const pane = tmux('list-panes', '-a', '-F', '#{pane_id}').trim().split('\n')[0];
      const tail = () => tmux('capture-pane', '-p', '-t', pane).split('\n').filter(line => line.trim()).slice(-14).join('\n');
      console.error(`[tui] screen:\n${tail()}`);
      tmux('send-keys', '-t', pane, '-l', '/model'); await new Promise(resolve => setTimeout(resolve, 300));
      tmux('send-keys', '-t', pane, 'Enter'); await new Promise(resolve => setTimeout(resolve, 1500));
      console.error(`[tui] /model:\n${tail()}`);
      tmux('send-keys', '-t', pane, 'Escape');
    } catch (tuiError) { console.error('[tui] unreadable:', String(tuiError)); }
    // The machine's own Codex layers (managed config, requirements), which apply to every CODEX_HOME.
    const system = existsSync('/etc/codex') ? readdirSync('/etc/codex') : [];
    console.error(`[catalog] /etc/codex: ${system.join(', ') || 'none'}${system.map(name => { try { return `\n--- ${name}\n${readFileSync(path.join('/etc/codex', name), 'utf8').slice(0, 1500)}`; } catch { return ''; } }).join('')}`);
    throw error;
  } finally {
    await transport.dispose();
    assert.deepEqual(await world.cleanup(), []);
  }
});
