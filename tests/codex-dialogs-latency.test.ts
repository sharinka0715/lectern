// Codex CLI's dialogs over a slow link (every target command waits 250 ms first, as over SSH): a declined command with
// guidance, Plan mode on and off, a question answered with notes and the review, an MCP approval; each key one target
// command (the pane checked and the screen read back in it), nothing sent twice. Skipped where codex is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageDisplay } from '../src/core/message-display';
import { cliScreen } from '../src/backend/cli-screen';
import { until, skipWithoutCodex } from './helpers/codex-sandbox';
import { dialogWorld } from './helpers/codex-dialogs';

const ROUND_TRIP_MS = 250;
/** The target commands an answer took: one read of the pane and screen, then the keys (each its own command). */
const keysOf = (runs: string[]) => runs.filter(tag => tag === 'codex.keys' || tag === 'codex.paste');

test('codex dialogs over a slow link: one round trip a key, each answer once', { skip: skipWithoutCodex, timeout: 600_000 }, async () => {
  const w = await dialogWorld('cxdlglat', ROUND_TRIP_MS);
  const say = async (id: string, text: string) => { await w.idle(id); await w.backend.sendMessage(w.workspace, id, text); };
  const answered = async <T>(run: () => Promise<T>) => { const from = w.runs.length; const value = await run(); return { value, runs: w.runs.slice(from) }; };
  try {
    const started = await answered(() => w.backend.createSession(w.workspace));
    const { id } = started.value;
    // One command starts Codex (a catalog copy, when the non-blocking questions are off, comes from the pane's own shell).
    assert.deepEqual(started.runs.filter(tag => /launch|catalog|stage/u.test(tag)), ['codex.launch']);
    w.display = new MessageDisplay(id);
    // "No, and tell Codex what to do differently" two rows down: Down, Down, Enter, then the guidance sent once.
    await say(id, 'touch it cx:escalate');
    const exec = await w.permission(id, 'Would you like to run the following command?');
    const tell = exec.card.options.find(option => option.writeIn)!;
    const declined = await answered(() => w.backend.answerPermission(w.workspace, id, exec.result.session.paneId!, exec.result.panePid!, exec.card,
      { kind: 'write', number: tell.number, text: 'Use the workspace over a slow link' }));
    assert.equal(declined.value, true);
    assert.equal(declined.runs.filter(tag => tag === 'codex.dialog_observe').length, 1, 'the dialog read once');
    assert.deepEqual(keysOf(declined.runs), ['codex.keys', 'codex.keys', 'codex.keys', 'codex.paste', 'codex.keys'], 'two arrows, Enter; the guidance pasted, Enter');
    await until(async () => { await w.read(id); return w.prompts().includes('Use the workspace over a slow link') || undefined; }, 'the guidance', w.timeout);
    assert.equal(w.prompts().filter(text => text === 'Use the workspace over a slow link').length, 1);
    // Plan mode: Shift+Tab once.
    let ready = await w.idle(id);
    const on = await answered(() => w.backend.turnAction(w.workspace, id, ready.session.paneId!, ready.panePid!, { kind: 'planMode', on: true }));
    assert.deepEqual(keysOf(on.runs), ['codex.keys']);
    // One question: notes on Blue (Down, Tab), written (a paste), Enter: the dialog closes.
    await say(id, 'ask me one cx:ask1');
    let page = await w.question(id, card => !card.input && card.options.some(option => option.label === 'Blue'), 'the question');
    const blue = page.card.options.find(option => option.label === 'Blue')!;
    const amend = await answered(() => w.backend.answerQuestion(w.workspace, id, page.result.session.paneId!, page.result.panePid!, page.card, { kind: 'amend', number: blue.number }));
    assert.deepEqual(keysOf(amend.runs), ['codex.keys', 'codex.keys']);
    page = await w.question(id, card => !!card.input?.focused, 'the notes');
    const text = await answered(() => w.backend.answerQuestion(w.workspace, id, page.result.session.paneId!, page.result.panePid!, page.card, { kind: 'text', text: 'slow note' }));
    assert.deepEqual(keysOf(text.runs), ['codex.paste']);
    page = await w.question(id, card => card.input?.value === 'slow note', 'the note');
    const submit = await answered(() => w.backend.answerQuestion(w.workspace, id, page.result.session.paneId!, page.result.panePid!, page.card, { kind: 'activate', number: page.card.input!.number }));
    assert.deepEqual([submit.value, keysOf(submit.runs)], [true, ['codex.keys']]);
    await until(async () => { await w.read(id); return w.display.getMessages().some(message => message.role === 'assistant' && message.text.includes('user_note: slow note')) || undefined; }, 'the answer', w.timeout);
    ready = await w.idle(id);
    await w.backend.turnAction(w.workspace, id, ready.session.paneId!, ready.panePid!, { kind: 'planMode', on: false });
    await until(async () => cliScreen((await w.read(id)).cli)?.executionMode()?.mode !== 'plan' || undefined, 'Default mode', w.timeout);
    // A question in Default mode too (blocking ones answer there with the non-blocking ones on): Down to Blue, Enter.
    await say(id, 'ask me in default mode cx:ask1');
    page = await w.question(id, card => !card.input && card.options.some(option => option.label === 'Blue'), 'the Default-mode question');
    const pick = await answered(() => w.backend.answerQuestion(w.workspace, id, page.result.session.paneId!, page.result.panePid!, page.card, { kind: 'activate', number: page.card.options.find(option => option.label === 'Blue')!.number }));
    assert.deepEqual([pick.value, keysOf(pick.runs)], [true, ['codex.keys', 'codex.keys']]);
    await until(async () => { await w.read(id); return w.display.getMessages().some(message => message.role === 'assistant' && message.text.includes('"answers":["Blue"]')) || undefined; }, 'the Default-mode answer', w.timeout);
    // An MCP tool's approval: Enter on the focused Allow, once.
    await say(id, 'echo it cx:echo');
    const mcp = await w.permission(id, 'Allow the fake MCP server to run tool "echo"?');
    const allow = await answered(() => w.backend.answerPermission(w.workspace, id, mcp.result.session.paneId!, mcp.result.panePid!, mcp.card, { kind: 'choose', number: 1 }));
    assert.deepEqual([allow.value, keysOf(allow.runs)], [true, ['codex.keys']]);
    await until(async () => { await w.read(id); return w.display.getMessages().some(message => message.role === 'assistant' && message.text.includes('echo: hi')) || undefined; }, 'the MCP result', w.timeout);
  } finally {
    assert.deepEqual(await w.close(), []);
  }
});
