// Plans for Codex CLI's dialogs (tests/codex-dialogs-backend.test.ts, scripts/codex-dialogs-e2e.mjs): send a message
// with `cx:<name>`. Each was run against Codex 0.177.3 (research: docs/codex.md).
import { fileURLToPath } from 'node:url';
import { call, lastOutput, MODELS, textOf } from './fake-codex.mjs';

/** config.toml for the fake MCP server (fake-mcp.mjs): pass as the sandbox's `extra`. */
export const MCP_SERVER_TOML = `[mcp_servers.fake]\ncommand = "node"\nargs = [${JSON.stringify(fileURLToPath(new URL('./fake-mcp.mjs', import.meta.url)))}]\nstartup_timeout_sec = 20\n`;
/** The fake's models with request_user_input_async offered to the first (its catalog lists the tool). */
export const ASYNC_MODELS = [{ ...MODELS[0], experimental_supported_tools: ['request_user_input_async'] }, ...MODELS.slice(1)];
const QUESTIONS = [
  { id: 'color', header: 'Color', question: 'Which color do you prefer?', options: [{ label: 'Red (Recommended)', description: 'A warm color.' }, { label: 'Blue', description: 'A cool color.' }] },
  { id: 'name', header: 'Name', question: 'What should the widget be called?', options: [{ label: 'Widget', description: 'Plain.' }, { label: 'Gadget', description: 'Fancy.' }] },
  { id: 'size', header: 'Size', question: 'Which size should the widget be?', options: [{ label: 'Small', description: 'Fits in a sidebar.' }, { label: 'Large', description: 'Takes the full width.' }] },
];
/** The non-blocking questions the async plans ask: suggested answers, a free one, an answer called Other. */
export const ASYNC_QUESTIONS = [{ title: 'Pick a color?', options: ['red', 'blue'] }, { title: 'Any notes?' }, { title: 'Pick a size?', options: ['small', 'Other'] },
  { title: 'Pick a shape?', options: ['round', 'square'] }];
/** Every answer the request's reply envelopes carry, oldest first: [index, answer] by the envelope's question id; with
 * `fresh`, only those after the newest prompt with a plan marker (this plan's, not an earlier turn's). */
export const asyncReplies = (body, fresh = false) => (body?.input ?? [])
  .slice(fresh ? Math.max(0, (body?.input ?? []).findLastIndex(entry => entry?.type === 'message' && entry.role === 'user' && /\bcx:[a-z0-9]/u.test(textOf(entry.content)))) : 0)
  .filter(entry => entry?.type === 'message' && entry.role === 'user')
  .map(entry => textOf(entry.content)).filter(text => text.includes('<send_user_message_question_reply>'))
  .flatMap(text => { try { return JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1)); } catch { return []; } })
  .map(reply => [JSON.parse(reply.questionItemId)[2], reply.answer]);
/** The four questions (`count`: the first ones), the turn held at gate `gate` until released, then the answers the model got. */
const heldAsync = (gate, count = 4) => [{ calls: [call.fn('request_user_input_async', { questions: ASYNC_QUESTIONS.slice(0, count) })] },
  context => asyncReplies(context.body, true).length ? { text: `Replies: ${JSON.stringify(asyncReplies(context.body, true))}` } : { gate, text: 'Waited.' }];
/** The first two questions, the turn ending at once (Codex drops them), then the answers the model got. */
const endedAsync = () => [{ calls: [call.fn('request_user_input_async', { questions: ASYNC_QUESTIONS.slice(0, 2) })] },
  context => ({ text: asyncReplies(context.body, true).length ? `Replies: ${JSON.stringify(asyncReplies(context.body, true))}` : 'Asked and done.' })];
/** The first two questions, then two commands that print (a second apart), then the answer: the turn never waits. */
const workedAsync = () => [{ calls: [call.fn('request_user_input_async', { questions: ASYNC_QUESTIONS.slice(0, 2) })] },
  { calls: [call.shell('echo step-one; sleep 1')] }, { calls: [call.shell('echo step-two; sleep 1')] },
  context => ({ text: asyncReplies(context.body, true).length ? `Replies: ${JSON.stringify(asyncReplies(context.body, true))}` : 'Worked on without answers.', phase: 'final_answer' })];
export const DIALOG_PLANS = {
  // A command that asks to leave the sandbox: "Would you like to run the following command?".
  escalate: [
    { calls: [call.shell('touch "$HOME/escalated-probe"', { sandbox_permissions: 'require_escalated', justification: 'Touch a file outside the workspace?' })] },
    context => ({ text: `Escalated result: ${lastOutput(context.body).slice(-120).trim()}` }),
  ],
  // A patch outside the workspace (its parent folder): "Would you like to make the following edits?".
  patch: [
    { calls: [call.patch('*** Begin Patch\n*** Add File: ../outside-edit.txt\n+outside\n*** End Patch\n')] },
    context => ({ text: `Patch result: ${lastOutput(context.body).slice(0, 160)}` }),
  ],
  // request_permissions (feature request_permissions_tool): "Would you like to grant these permissions?".
  perms: [
    { calls: [call.fn('request_permissions', { reason: 'Need the network', permissions: { network: { enabled: true } } }, 'permissions')] },
    context => ({ text: `Permissions result: ${lastOutput(context.body).slice(0, 200)}` }),
  ],
  // An MCP tool without annotations (its approval), and one asking for a form.
  echo: [{ calls: [call.fn('echo', { text: 'hi' }, 'mcp__fake')] }, context => ({ text: `MCP result: ${lastOutput(context.body).slice(0, 200)}` })],
  form: [{ calls: [call.fn('form', {}, 'mcp__fake')] }, context => ({ text: `Form result: ${lastOutput(context.body).slice(0, 300)}` })],
  // Three questions (Plan mode, or the default_mode_request_user_input feature).
  ask3: [{ calls: [call.ask(QUESTIONS)] }, context => ({ text: `You answered: ${lastOutput(context.body).slice(0, 300)}` })],
  ask1: [{ calls: [call.ask(QUESTIONS.slice(0, 1))] }, context => ({ text: `You answered: ${lastOutput(context.body).slice(0, 300)}` })],
  // A proposed plan (Plan mode): "Implement this plan?".
  plan: [{ text: 'Here is my plan.\n\n<proposed_plan>\n# Plan\n\n- Step one: read the code.\n- Step two: write the fix.\n</proposed_plan>\n' }],
  // request_user_input_async (ASYNC_MODELS) answered from Lectern's cards (codex-async-answer-backend, codex-dialogs-e2e):
  // three questions while the turn waits at gate `aqrun`, then what the model got (every reply envelope's answers);
  // two that the turn leaves unanswered (it ends at once), answered after it.
  aqrun: heldAsync('aqrun'), aqterm: heldAsync('aqterm'), aqe2e: heldAsync('aqe2e'),
  aqend: endedAsync(), aqskip: endedAsync(),
  // Two questions while the turn waits at the gate (answered in their countdown, or after it ran out); two the turn works
  // on past (two commands with output), never waiting for them, then ends (aqwork; aqwork2 for a second run).
  aqcount: heldAsync('aqcount', 2), aqexpire: heldAsync('aqexpire', 2), aqcountlat: heldAsync('aqcountlat', 2), aqexpirelat: heldAsync('aqexpirelat', 2),
  aqwork: workedAsync(), aqwork2: workedAsync(), aqworke2e: workedAsync(),
  // request_user_input_async (ASYNC_MODELS): answered {"accepted":true} at once.
  asyncq: [{ calls: [call.fn('request_user_input_async', { questions: [{ title: 'Pick a color?', options: ['red', 'blue'] }, { title: 'Any notes?' }] })] },
    context => ({ text: `Asked: ${lastOutput(context.body).slice(0, 120)}` })],
};
