// Example plans for the fake (fake-codex.mjs): send a message with `cx:<name>` to run one. Each was run against
// Codex 0.177.3 by probe-plans.mjs (`code-*` with CODE_MODEL, `ask` with the default_mode_request_user_input
// feature; `held` waits for fake.release); the comments say what the screen shows.
import { agentIdOf, call, lastOutput } from './fake-codex.mjs';

const PATCH = '*** Begin Patch\n*** Add File: hello.txt\n+hello from the fake\n*** End Patch\n';
export const DEMO_PLANS = {
  // A reply after a reasoning summary, with a reported usage (the context: input + output tokens).
  demo: [{ reasoning: '**Thinking**\n\nLooking at the request.', text: 'Hello from the fake model.', usage: { input: 5000, output: 30 } }],
  // Commentary, a shell command (classic exec_command), then the answer quoting its output.
  tool: [
    { text: 'I will run a command.', phase: 'commentary', calls: [call.shell('echo hi-from-tool')] },
    context => ({ text: `The command printed: ${lastOutput(context.body).slice(-120).trim()}`, phase: 'final_answer' }),
  ],
  // apply_patch (classic, freeform): adds hello.txt in the working folder.
  patch: [{ calls: [call.patch(PATCH)] }, { text: 'Added hello.txt.' }],
  // Code mode (CODE_MODEL): a shell command and a patch inside `exec` cells (nested CommandExecution / FileChange).
  'code-tool': [
    { text: 'Running it in code mode.', phase: 'commentary', calls: [call.execShell('echo hi-from-code')] },
    context => ({ text: `The cell printed: ${lastOutput(context.body).slice(-160).trim()}`, phase: 'final_answer' }),
  ],
  'code-patch': [{ calls: [call.execPatch(PATCH)] }, { text: 'Added hello.txt in code mode.' }],
  // A classic subagent: spawn it with its own plan (cx:child), wait for it, answer.
  agent: [
    { calls: [call.spawn('Do the child task. cx:child')] },
    context => ({ calls: [call.wait([agentIdOf(lastOutput(context.body))])] }),
    context => ({ text: `The subagent finished: ${lastOutput(context.body).slice(0, 200)}` }),
  ],
  child: [{ text: 'Child task done.' }],
  // A code-mode subagent (multi-agent v2: collaboration.spawn_agent / wait_agent).
  'code-agent': [
    { calls: [call.spawnV2('helper', 'Do the child task. cx:child')] },
    { calls: [call.waitV2(20_000)] },
    context => ({ text: `The helper finished: ${lastOutput(context.body).slice(0, 200)}` }),
  ],
  // A question card: in Default mode only with the feature default_mode_request_user_input (codexSandbox's
  // `features`), else the tool output says it is unavailable there (Plan mode has it).
  ask: [
    { calls: [call.ask([{ id: 'color', header: 'Color', question: 'Which color do you prefer?',
      options: [{ label: 'Red (Recommended)', description: 'A warm color.' }, { label: 'Blue', description: 'A cool color.' }] }])] },
    context => ({ text: `You answered: ${lastOutput(context.body).slice(0, 200)}` }),
  ],
  // A command that asks to leave the sandbox: the approval dialog (default on-request policy). Esc ends the turn.
  escalate: [
    { calls: [call.shell('touch "$HOME/escalated-probe"', { sandbox_permissions: 'require_escalated', justification: 'Do you allow the fake to touch a file outside the workspace?' })] },
    context => ({ text: `Escalated command result: ${lastOutput(context.body).slice(-160).trim()}` }),
  ],
  // A slow stream (the busy screen, the streamed preview): 12 lines, half a second apart.
  slow: [{ reasoning: 'Taking my time.', chunks: Array.from({ length: 12 }, (_, i) => ({ text: `line ${i + 1}\n`, delay: 500 })) }],
  // A large reported context (150K of the fake model's 190K), and one past its auto-compaction limit (171K).
  big: [{ text: 'A big context.', usage: { input: 150000, cached: 120000, output: 500, reasoning: 200 } }],
  huge: [{ text: 'A huge context.', usage: { input: 180000, cached: 100000, output: 500 } }],
  // HTTP 500 (Codex retries: 4 requests with the sandbox's retry settings), then its error line.
  fail: [{ status: 500, message: 'fake overload' }],
  // The ChatGPT usage limit (HTTP 429 usage_limit_reached, resets in an hour).
  limit: [() => ({ status: 429, body: { error: { type: 'usage_limit_reached', message: 'limit', plan_type: 'plus', resets_at: Math.floor(Date.now() / 1000) + 3600 } } })],
  // A turn that waits for the test: fake.release('held').
  held: [{ gate: 'held', text: 'Released.' }],
};
