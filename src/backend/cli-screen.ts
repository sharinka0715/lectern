// How the controller (src/main/controller.ts) reads the screen of a CLI other than Claude Code. Claude Code's screen
// arrives as text (ReadResult.screen, viewport) that the controller parses itself; another CLI's backend reads its
// own layout and returns that reading as ReadResult.cli (cli-backend.ts CliRead), and that CLI's adapter answers
// the controller's questions about it: the status, the streamed reply, a dialog, the turn controls, whether the box
// takes a setting now. Antigravity CLI's adapter is src/agy/adapter.ts, Codex CLI's src/codex/adapter.ts.
import type { NativePermissionScreen } from '../shared/native-permission';
import type { NativeQuestionScreen } from '../shared/native-question';
import type { TurnControls } from '../shared/turn-controls';
import type { ExecutionModeObservation } from '../core/session-telemetry';
import type { ScreenPreview } from '../core/screen';
import type { GoalIndicator } from '../core/goal-screen';
import type { CliRead } from './cli-backend';
import { agyScreenAdapter } from '../agy/adapter';
import { codexScreenAdapter } from '../codex/adapter';

/** The turn controls the controller works out the same for every CLI, which the adapter completes (turnControls). */
export interface CliTurnBasics {
  /** A turn runs and nothing keeps the controls from showing it (no history still loading, no input under way). */
  running: boolean;
  /** Stopping it is possible now. */
  canStop: boolean;
  /** The queue behind it: none while history is still loading. */
  queued: string[];
}

/** One CLI's answers about its screen reading `R`. A plain object literal: cliScreen binds each of its methods. */
export interface CliScreenAdapter<R> {
  /** What the screen shows the CLI doing (a dialog waits, a spinner works): the status after a terminal takeover. */
  status(read: R): 'waiting' | 'working' | 'idle' | 'unknown';
  /** The permission mode shown (its status line or the box's hint); undefined: not shown. */
  executionMode(read: R): ExecutionModeObservation | undefined;
  /** The current turn's reply as the screen shows it so far (MessageDisplay.ingestPreview); `known`: as read so far. */
  preview(read: R, userText: string, known: string): ScreenPreview;
  /** A turn runs (the spinner row). */
  busy(read: R): boolean;
  /** The CLI's input box is shown and empty. */
  composerEmpty(read: R): boolean;
  /** The dialog in place of the input box, as a permission card (a tool's, a question, a folder's trust…). */
  dialog(read: R): NativePermissionScreen | undefined;
  /** A question dialog as the question card (the one Claude Code's questions use), answered with QuestionAction keys
   * (CliBackend.answerQuestion); a CLI without one leaves its questions to `dialog` (Antigravity CLI). */
  question?(read: R): NativeQuestionScreen | undefined;
  /** The box takes a typed /model or /effort now: shown and empty, no turn, no dialog (the pane's state is the controller's). */
  settingsReady(read: R): boolean;
  /** The messages queued behind the running turn, as the screen lists them. */
  queued(read: R): string[];
  /** Background commands (and timers) the screen lists under the box: after a reply, the CLI is "shell" with them.
   * Undefined: the screen's count is not that now (Codex's counts the command running in front as one too). */
  tasks(read: R): number | undefined;
  /** Running subagents the screen lists (e.g. Antigravity CLI's subagent list or footer); supplements listing polls. */
  subagents?(read: R): number | undefined;
  /** The pane as the terminal view shows it, in place of the screen the controller reads for Claude Code. */
  display(read: R): string | undefined;
  /** `basics` completed: the prompt a rewind put back into the box (`memory.restoredDraft`) while the box still holds
   * it, whether other text there keeps Lectern from sending, a queue going in now. */
  turnControls(read: R, memory: { restoredDraft?: string } | undefined, basics: CliTurnBasics): TurnControls;
  /** A CLI that shows its goal on the screen (Codex CLI's hint row): the indicator (active or paused; none: no goal going
   * on) and whether the screen is there to say so (`shown`: two such reads without one end an active goal). */
  goal?(read: R): { indicator?: GoalIndicator; shown: boolean };
  /** Codex CLI's non-blocking questions: the live part their cards need (shared/codex-async.ts). */
  asyncQuestions?(read: R): import('../shared/codex-async').CodexAsyncSnapshot | undefined;
}

/** An adapter's methods with the read given: what the controller calls. */
export type CliScreen = { readonly kind: CliRead['kind'] } & {
  readonly [K in keyof CliScreenAdapter<unknown>]: NonNullable<CliScreenAdapter<unknown>[K]> extends (read: unknown, ...rest: infer P) => infer T ? (...rest: P) => T : never;
};

function bind<R>(kind: CliRead['kind'], adapter: CliScreenAdapter<R>, read: R): CliScreen {
  const bound: Record<string, unknown> = { kind };
  for (const [name, method] of Object.entries(adapter) as [string, (read: R, ...rest: unknown[]) => unknown][])
    bound[name] = (...rest: unknown[]) => method(read, ...rest);
  return bound as CliScreen;
}

/** The screen of a CLI other than Claude Code, through its adapter; undefined for Claude Code's (no ReadResult.cli). */
export function cliScreen(cli: CliRead | undefined): CliScreen | undefined {
  if (!cli) return undefined;
  switch (cli.kind) {
    case 'agy': return bind(cli.kind, agyScreenAdapter, cli.read);
    case 'codex': return bind(cli.kind, codexScreenAdapter, cli.read);
  }
}
