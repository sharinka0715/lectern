// Codex CLI's /goal on the screen (0.177.3, tui/src/bottom_pane/footer.rs goal_status_indicator_line): the hint row's
// right-hand indicator, magenta, "Pursuing goal (7s)" while it works toward it (a timer or the tokens used), "Goal
// paused (/goal resume)" after a stop or /goal pause, "Goal stalled (/goal resume)" (blocked) and "Goal hit usage limits
// (/goal resume)" waiting for /goal resume, "Goal unmet (…)" / "Goal abandoned" out of budget, "Goal achieved (…)". Plan
// mode's indicator ("Plan mode (shift+tab to cycle)") takes its place. The records (transcript.ts goalDrafts) say what
// the goal is; this says whether it still goes on, as Claude Code's "◎ /goal active" does (core/goal-screen.ts).
import type { GoalIndicator } from '../core/goal-screen';
import type { CodexScreen } from './screen';

/** The goal as the hint row shows it: `indicator` (active, or paused waiting for /goal resume; none: no goal going on,
 * or it ended) and `shown` (the row is there to say so: the box and its hint row, no Plan mode in the indicator's place). */
export function codexGoalIndicator(screen: CodexScreen): { indicator?: GoalIndicator; shown: boolean } {
  const hints = screen.hints, shown = !!screen.composer && !!hints && !hints.planMode && !hints.backtrack && !hints.historySearch && !hints.shortcuts;
  const label = hints?.goal;
  if (!label) return { shown };
  const active = /^Pursuing goal(?: \(([^)]*)\))?$/u.exec(label);
  if (active) return { indicator: { state: 'active', ...(active[1] && { elapsed: active[1] }) }, shown: true };
  if (/^Goal (?:paused|stalled|hit usage limits) \(\/goal resume\)$/u.test(label)) return { indicator: { state: 'paused' }, shown: true };
  return { shown };
}
