// A Persistent turn for the fake (research/config-models.md §4.4; sandbox-probed with Codex CLI 0.177.3,
// scratch/codex/impl/settings-probe/p4-persistent.mjs): a model listing the "persistent" level (Codex sends it to the
// API as effort "disabled", with its persistent-mode instructions, a turn budget and clock.sleep) and the async message
// tool (send_message_to_user_async, offered when the catalog lists it among experimental_supported_tools).
// The plan `persist`: commentary and a command; a final answer with end_turn false (Codex samples again, the turn goes
// on); a 3 s sleep; an async message and a 60 s sleep; then (new input ends the sleep early) an answer that says
// whether it saw "steer note", sampled again, and a 60 s sleep to be stopped.
import { call, modelInfo } from './fake-codex.mjs';

export const PERSISTENT_MODEL = modelInfo({ slug: 'gpt-fake-astra', displayName: 'Fake Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'persistent'],
  defaultEffort: 'low', priority: 0, extra: { experimental_supported_tools: ['send_message_to_user_async'],
    model_messages: { persistent_turn_budget: { instructions: 'Fake persistent budget.', deadline_template: 'Deadline: {{ deadline }}', budget_seconds: 86400, refresh_interval_seconds: 43200 } } } });

const sleep = ms => call.fn('sleep', { duration_ms: ms }, 'clock');
// A step without calls leaves no call id, so the fake would answer the same step again after it: the step after an
// answer sampled again tells by the input's last item.
const lastSays = (context, words) => {
  const last = (context.body?.input ?? []).at(-1);
  return last?.type === 'message' && last.role === 'assistant' && JSON.stringify(last.content).includes(words);
};
/** `beforeHeadsUp`: how long the turn sleeps after its first answer before its async message (the desktop test leaves the
 * conversation meanwhile: on a slow macOS runner 3 s was gone before it had). */
export const persistentPlans = ({ beforeHeadsUp = 3000 } = {}) => ({
  persist: [
    { text: 'Looking into it.', phase: 'commentary', calls: [call.shell('echo working')] },
    context => lastSays(context, 'First result') ? { calls: [sleep(beforeHeadsUp)] } : { text: 'First result: all good.', phase: 'final_answer', endTurn: false },
    { calls: [call.fn('send_message_to_user_async', { message: 'Heads up: still watching.' }), sleep(60_000)] },
    context => lastSays(context, 'Noted') ? { calls: [sleep(60_000)] }
      : { text: `Noted: ${JSON.stringify(context.body?.input ?? '').includes('steer note') ? 'steer seen' : 'no steer'}.`, phase: 'final_answer', endTurn: false },
    { text: 'unreachable', phase: 'final_answer' },
  ],
});
export const PERSISTENT_PLANS = persistentPlans();
