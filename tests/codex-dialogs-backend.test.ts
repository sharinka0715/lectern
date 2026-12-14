// A real Codex CLI's dialogs through CodexBackend (sandbox, loopback fake, its MCP server, private tmux), each answered
// from its card and its result read back from the rollout: a declined command with guidance (sent as the next message),
// a patch, a permissions request, an MCP tool's approval and form, three questions in Plan mode (notes, a skipped one,
// the review), the plan's implement offer, Plan mode on and off, async questions offered by default and not once turned off.
// Skipped where codex is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { cliScreen } from '../src/backend/cli-screen';
import { MessageDisplay } from '../src/core/message-display';
import { skipWithoutCodex, until } from './helpers/codex-sandbox';
import { dialogWorld } from './helpers/codex-dialogs';

test('codex dialogs: approvals, an MCP approval and form, questions, the implement offer, Plan mode, async questions', { skip: skipWithoutCodex, timeout: 600_000 }, async () => {
  const w = await dialogWorld('cxdlgs');
  const say = async (id: string, text: string) => { await w.idle(id); await w.backend.sendMessage(w.workspace, id, text); };
  const reply = (id: string, text: string) => until(async () => { await w.read(id); return w.display.getMessages().some(message => message.role === 'assistant' && message.text.includes(text)) || undefined; }, text, w.timeout);
  try {
    const { id } = await w.backend.createSession(w.workspace);
    w.display = new MessageDisplay(id);
    // 1. A command's approval declined with guidance: Codex ends the turn, the words go in as the next message.
    await say(id, 'touch it cx:escalate');
    const exec = await w.permission(id, 'Would you like to run the following command?');
    assert.equal(exec.result.nativeWaitingFor, 'permission prompt');
    const tell = exec.card.options.find(option => option.writeIn)!;
    assert.match(tell.label, /^No, and tell Codex what to do differently/u);
    assert.equal(await w.backend.answerPermission(w.workspace, id, exec.result.session.paneId!, exec.result.panePid!, exec.card,
      { kind: 'write', number: tell.number, text: 'Do it in the workspace instead' }), true);
    await until(async () => { await w.read(id); return w.prompts().includes('Do it in the workspace instead') || undefined; }, 'the guidance as a prompt', w.timeout);
    assert.ok(!existsSync(path.join(w.world.sandbox.home, 'escalated-probe')), 'the command did not run');
    // 2. A patch: every edit asks under Read Only (the sandbox's folders are all writable otherwise), set in the
    // terminal (/permissions, 4th row) as a user would; "Yes, proceed".
    await w.permissions(id, 4, 'Read Only');
    await say(id, 'patch it cx:patch');
    const patch = await w.permission(id, 'Would you like to make the following edits?');
    const yes = patch.card.options.find(option => option.label.startsWith('Yes, proceed'))!;
    assert.equal(await w.backend.answerPermission(w.workspace, id, patch.result.session.paneId!, patch.result.panePid!, patch.card, { kind: 'choose', number: yes.number }), true);
    await reply(id, 'Patch result');
    assert.ok(existsSync(path.join(w.world.sandbox.root, 'outside-edit.txt')));
    await w.permissions(id, 1, 'Workspace');
    // 3. A permissions request, declined with Esc (this request only; the turn goes on).
    await say(id, 'need perms cx:perms');
    const perms = await w.permission(id, 'Would you like to grant these permissions?');
    assert.equal(await w.backend.answerPermission(w.workspace, id, perms.result.session.paneId!, perms.result.panePid!, perms.card, { kind: 'cancel' }), true);
    await reply(id, 'Permissions result: {"permissions":{"network":null');
    // 4. An MCP tool's approval: Allow.
    await say(id, 'echo it cx:echo');
    const mcp = await w.permission(id, 'Allow the fake MCP server to run tool "echo"?');
    assert.deepEqual(mcp.card.content, ['text: hi']);
    assert.equal(await w.backend.answerPermission(w.workspace, id, mcp.result.session.paneId!, mcp.result.panePid!, mcp.card, { kind: 'choose', number: 1 }), true);
    await reply(id, 'echo: hi');
    // 5. An MCP form, field by field: a choice, a text, a choice; the server gets what was filled in.
    await say(id, 'form it cx:form');
    let field = await w.question(id, card => card.activeTab === 0 && card.options.some(option => option.label === 'True'), 'the form');
    assert.equal(field.result.nativeWaitingFor, 'input needed');
    assert.equal(await w.backend.answerQuestion(w.workspace, id, field.result.session.paneId!, field.result.panePid!, field.card, { kind: 'activate', number: 1 }), false);
    field = await w.question(id, card => card.activeTab === 1, 'the text field');
    await w.backend.answerQuestion(w.workspace, id, field.result.session.paneId!, field.result.panePid!, field.card, { kind: 'text', text: 'Gizmo' });
    field = await w.question(id, card => card.activeTab === 1 && card.input?.value === 'Gizmo', 'the text written');
    await w.backend.answerQuestion(w.workspace, id, field.result.session.paneId!, field.result.panePid!, field.card, { kind: 'activate', number: field.card.input!.number });
    field = await w.question(id, card => card.activeTab === 2, 'the last field');
    const large = field.card.options.find(option => option.label === 'Large')!;
    assert.equal(await w.backend.answerQuestion(w.workspace, id, field.result.session.paneId!, field.result.panePid!, field.card, { kind: 'activate', number: large.number }), true);
    await reply(id, 'Gizmo');
    assert.match(w.display.getMessages().filter(message => message.role === 'assistant').at(-1)!.text, /"confirm":true.*"size":"large"|"size":"large".*"confirm":true/u);
    // 6. Plan mode from Lectern: Shift+Tab, confirmed by the hint row.
    let ready = await w.idle(id);
    await w.backend.turnAction(w.workspace, id, ready.session.paneId!, ready.panePid!, { kind: 'planMode', on: true });
    await until(async () => cliScreen((await w.read(id)).cli)?.executionMode()?.mode === 'plan' || undefined, 'Plan mode', w.timeout);
    // 7. Three questions: notes on Blue, the second skipped, the third left; the review; Proceed.
    await say(id, 'ask me three cx:ask3');
    let page = await w.question(id, card => card.activeTab === 0 && !card.input, 'question 1');
    assert.deepEqual(page.card.options.map(option => option.kind), ['choice', 'choice', 'other', 'submit']);
    const blue = page.card.options.find(option => option.label === 'Blue')!;
    await w.backend.answerQuestion(w.workspace, id, page.result.session.paneId!, page.result.panePid!, page.card, { kind: 'amend', number: blue.number });
    page = await w.question(id, card => card.activeTab === 0 && !!card.input?.focused, 'the notes');
    await w.backend.answerQuestion(w.workspace, id, page.result.session.paneId!, page.result.panePid!, page.card, { kind: 'text', text: 'my note' });
    page = await w.question(id, card => card.input?.value === 'my note', 'the note written');
    await w.backend.answerQuestion(w.workspace, id, page.result.session.paneId!, page.result.panePid!, page.card, { kind: 'activate', number: page.card.input!.number });
    page = await w.question(id, card => card.activeTab === 1, 'question 2');
    assert.deepEqual(page.card.tabs.map(tab => tab.answered), [true, false, false]);
    await w.backend.answerQuestion(w.workspace, id, page.result.session.paneId!, page.result.panePid!, page.card, { kind: 'next' });
    page = await w.question(id, card => card.activeTab === 2, 'question 3');
    const submit = page.card.options.find(option => option.kind === 'submit')!;
    await w.backend.answerQuestion(w.workspace, id, page.result.session.paneId!, page.result.panePid!, page.card, { kind: 'activate', number: submit.number });
    page = await w.question(id, card => card.kind === 'review', 'the review');
    assert.deepEqual(page.card.review, [{ question: 'Which color do you prefer?', answer: 'Blue · my note' }]);
    assert.equal(await w.backend.answerQuestion(w.workspace, id, page.result.session.paneId!, page.result.panePid!, page.card, { kind: 'activate', number: 1 }), true);
    await reply(id, 'You answered:');
    const asked = w.tools().find(tool => tool.name === 'AskUserQuestion' && !JSON.parse(tool.input).async)!;
    assert.deepEqual(asked.answers, [{ question: 'Which color do you prefer?', header: 'Color', answer: 'Blue', notes: 'my note' },
      { question: 'What should the widget be called?', header: 'Name' }, { question: 'Which size should the widget be?', header: 'Size' }]);
    // 8. The plan's implement offer: "No, stay in Plan mode".
    await say(id, 'plan it cx:plan');
    const offer = await w.permission(id, 'Implement this plan?');
    assert.equal(offer.card.kind, 'native-dialog');
    const stay = offer.card.options.find(option => option.label === 'No, stay in Plan mode')!;
    assert.equal(await w.backend.answerPermission(w.workspace, id, offer.result.session.paneId!, offer.result.panePid!, offer.card, { kind: 'choose', number: stay.number }), true);
    ready = await w.idle(id);
    assert.equal(cliScreen(ready.cli)?.executionMode()?.mode, 'plan');
    await w.backend.turnAction(w.workspace, id, ready.session.paneId!, ready.panePid!, { kind: 'planMode', on: false });
    await until(async () => cliScreen((await w.read(id)).cli)?.executionMode()?.mode !== 'plan' || undefined, 'Default mode', w.timeout);
    // 9. Lectern's sessions offer non-blocking questions by default, and blocking ones in Default mode too.
    assert.ok(w.world.fake.requests.filter(request => request.kind === 'main').every(request => request.tools.includes('request_user_input_async')
      && request.tools.includes('message_user.request_user_input')));
    // 10. A new hook at the next start: "Hooks need review" is a card; "Trust all and continue" gives the box. This start
    // has non-blocking questions turned off (Settings → Session): blocking ones only (blocking-questions.ts).
    w.backend.setAsyncQuestions(false);
    writeFileSync(path.join(w.world.sandbox.codexHome, 'hooks.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'true', timeout: 5 }] }] } }));
    const second = await w.backend.createSession(w.workspace);
    w.display = new MessageDisplay(second.id);
    const hooks = await w.permission(second.id, 'Hooks need review');
    assert.equal(hooks.card.kind, 'native-dialog');
    const trust = hooks.card.options.find(option => option.label === 'Trust all and continue')!;
    assert.equal(await w.backend.answerPermission(w.workspace, second.id, hooks.result.session.paneId!, hooks.result.panePid!, hooks.card, { kind: 'choose', number: trust.number }), true);
    await w.idle(second.id);
    // 11. No async tool offered there, the blocking one still.
    const from = w.world.fake.requests.length;
    await say(second.id, 'hello without async questions');
    await reply(second.id, 'REPLY to: hello without async questions');
    const sent = w.world.fake.requests.slice(from).filter(request => request.kind === 'main');
    assert.ok(sent.length && sent.every(request => !request.tools.includes('request_user_input_async') && request.tools.includes('message_user.request_user_input')));
  } finally {
    assert.deepEqual(await w.close(), []);
  }
});
