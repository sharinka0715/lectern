// How the compatibility matrix splits one release's scenarios across two CI jobs that run at the
// same time (`npm run test:cc-matrix -- --shard 1/2`, claude-code-compat.yml). Every scenario runs
// in exactly one shard, in its usual order; each shard installs the release, starts its own fake
// API and creates the sandbox phases its scenarios use, and checks isolation and cleanup itself.
// Importing this module runs nothing.
//
// A sandbox phase's scenarios share one Claude configuration, and Claude Code shows some things
// once per configuration: from 2.1.340 a notice that auto mode's built-in check ends, written as a
// child of the first tool call that needs the check, beside its result. So the first shard runs
// `main` from its start through interrupt-restore exactly as a whole run does (with interrupt-restore
// first in a fresh sandbox, the notice took its stopped tool call and the reply lost its interrupted
// mark: 2.1.340, 2026-12-10; Lectern's bug, fixed in TranscriptStore on 2026-12-11, the order kept), and
// the second shard starts its own `main` sandbox at btw.

/** [shard, seconds] per scenario. Seconds on a GitHub runner (ubuntu-latest), the mean of the six
 * jobs for 2.1.332, 2.1.337 and 2.1.340 in compatibility runs 48538223854 and 48544156355
 * (2026-12-10, all scenarios in one job): from a scenario's start line to the next, so a sandbox
 * phase's setup counts toward its first scenario. By these both shards take 12 minutes for 2.1.332
 * and 2.1.337 (2.1.321, the slowest: 14.8 and 16.6). Update after a large change in a scenario's
 * time (report.md lists the seconds per scenario). */
export const scenarioPlan = {
  // Shard 1: main up to and including interrupt-restore, then the rewind phase.
  'new-chat': [1, 5], trust: [1, 8], 'trust-repository': [1, 8], streaming: [1, 31], tools: [1, 4], permission: [1, 7], 'auto-confirm': [1, 4],
  question: [1, 44], 'thinking-tasks': [1, 9], 'turn-controls': [1, 32], 'interrupt-restore': [1, 157],
  'rewind-choices': [1, 162], 'rewind-shell-paste': [1, 16], 'bang-command': [1, 16], 'rewind-after-stop': [1, 135], 'multiline-input': [1, 79],
  // Shard 2: the other phases, each with its own app and configuration, and main from btw on.
  'composer-placeholder': [2, 12], onboarding: [2, 7], 'custom-settings': [2, 18], 'server-check': [2, 14],
  'file-links': [2, 28], bypass: [2, 60], 'subagent-shells': [2, 18],
  btw: [2, 73], compact: [2, 13], 'withdraw-queue': [2, 45], 'rewind-compact': [2, 21], session: [2, 37], background: [2, 25], 'preview-rows': [2, 21],
  history: [2, 27], attachment: [2, 8], subagents: [2, 99], 'subagent-stop': [2, 70], 'task-column': [2, 12],
  'subagent-progress': [2, 54], goal: [2, 53], 'dialog-hooks': [2, 46],
};
/** A scenario missing from the table (new or renamed) is assumed to take about a minute. */
export const defaultSeconds = 60;
export const SHARD_COUNT = 2;

const phaseOf = scenario => scenario.sandboxPhase ?? 'main';
const secondsOf = scenario => scenarioPlan[scenario.id]?.[1] ?? defaultSeconds;

/** Both shards of `scenarios` (in their order): `[{ scenarios, seconds }, …]`, 0-based. A scenario
 * missing from `scenarioPlan` joins the shard of the scenario of its phase just before it (just after
 * it when it comes first), so its sandbox stays as a whole run has it; a scenario of a phase of its
 * own goes to the shard with less time so far. */
export function splitScenarios(scenarios) {
  const owner = new Map(scenarios.filter(scenario => scenario.id in scenarioPlan).map(scenario => [scenario.id, scenarioPlan[scenario.id][0] - 1]));
  const load = shard => scenarios.filter(scenario => owner.get(scenario.id) === shard).reduce((sum, scenario) => sum + secondsOf(scenario), 0);
  scenarios.forEach((scenario, index) => {
    if (owner.has(scenario.id)) return;
    const samePhase = other => owner.has(other.id) && phaseOf(other) === phaseOf(scenario);
    const near = scenarios.slice(0, index).findLast(samePhase) ?? scenarios.slice(index + 1).find(samePhase);
    const loads = Array.from({ length: SHARD_COUNT }, (_, shard) => load(shard));
    owner.set(scenario.id, near ? owner.get(near.id) : loads.indexOf(Math.min(...loads)));
  });
  return Array.from({ length: SHARD_COUNT }, (_, shard) => ({ scenarios: scenarios.filter(scenario => owner.get(scenario.id) === shard), seconds: load(shard) }));
}

/** `i/n` (1-based) as `{ index, count }`; undefined for none. Only 1/1 and the two shards exist. */
export function parseShard(text) {
  if (text === undefined || text === '') return undefined;
  const match = /^(\d+)\/(\d+)$/.exec(String(text).trim());
  const shard = match && { index: Number(match[1]), count: Number(match[2]) };
  if (!shard || ![1, SHARD_COUNT].includes(shard.count) || shard.index < 1 || shard.index > shard.count) {
    throw new Error(`--shard takes 1/1 or i/${SHARD_COUNT} (1 <= i <= ${SHARD_COUNT}), not ${text}`);
  }
  return shard;
}

/** The scenarios shard `shard` ({ index, count }, or undefined for all) runs, and its estimated seconds. */
export function shardScenarios(scenarios, shard) {
  if (!shard || shard.count === 1) {
    return { scenarios, seconds: scenarios.reduce((sum, scenario) => sum + secondsOf(scenario), 0) };
  }
  return splitScenarios(scenarios)[shard.index - 1];
}
