// Codex CLI's screen for the controller (backend/cli-screen.ts): what CodexBackend.readSession read of Codex's own layout
// (screen.ts, dialogs.ts, status-line.ts, preview.ts), as ReadResult.cli.
import type { CliScreenAdapter } from '../backend/cli-screen';
import type { ReadResult } from '../backend';
import type { CodexScreen } from './screen';
import { codexLoading, codexScreenStatus } from './screen';
import { codexDialogCard, codexPermissionScreen, codexSubagentReviewScreen } from './dialogs';
import { codexQuestionScreen, type CodexQuestionMemo } from './questions';
import { codexPreview, type CodexTurnOnScreen } from './preview';
import { codexExecutionMode } from './observation';
import { codexGoalIndicator } from './goal';
import type { CodexAsyncSnapshot } from '../shared/codex-async';

/** What CodexBackend.readSession read of Codex's screen. `title`: the pane's title (Codex's activity there); `display`:
 * the pane's rows as plain text for the read-only terminal view; `bypass`: Lectern started it with full access. */
export interface CodexRead { screen: CodexScreen; title?: string; lastTurn?: CodexTurnOnScreen; threadId?: string; display?: string; bypass?: boolean;
  /** The question set on screen as Lectern knows it (questions.ts): what its own keys answered. */
  questions?: CodexQuestionMemo;
  /** Non-blocking questions: how many Codex holds, what became of them beyond the records (CodexBackend.asyncState). */
  async?: CodexAsyncSnapshot;
  /** Subagents persistently needing approval (`! Approval needed in …`) with no open approval dialog yet. */
  subagentApprovalReview?: string[] }

const flat = (text: string) => text.replace(/\s+/gu, '');
/** Every message waiting to go in (Lectern sends with Tab while a reply runs; Enter is a steer): steers waiting for a
 * tool call, those the server put off to the turn's end, then the queue. */
const pendingTexts = (screen: CodexScreen) => screen.pending ? [...screen.pending.steer, ...screen.pending.endOfTurn, ...screen.pending.queued].map(item => item.text) : [];

export const codexScreenAdapter: CliScreenAdapter<CodexRead> = {
  status: read => read.subagentApprovalReview?.length ? 'waiting' : codexScreenStatus(read.screen, read.title),
  // Full access shows as such in the status line ("Full Access"), launched with it or switched to it.
  executionMode: read => codexExecutionMode(read.screen.statusLine, !!read.screen.hints?.planMode),
  preview: (read, userText, known) => codexPreview(read.screen, read.lastTurn, userText, known, read.title),
  busy: read => !!read.screen.busy,
  composerEmpty: read => !!read.screen.composer?.empty,
  // Only a dialog that asks (an approval, a question, folder trust, hooks review, a notice to choose): a list panel the
  // user opened in the terminal (/model) is theirs; a persistent `! Approval needed in …` surfaces a review card.
  dialog: read => read.screen.dialog && codexDialogCard(read.screen.dialog) === 'permission' ? codexPermissionScreen(read.screen.dialog)
    : read.subagentApprovalReview?.length ? codexSubagentReviewScreen(read.subagentApprovalReview) : undefined,
  // request_user_input, its unanswered confirmation and MCP forms: Claude Code's question card (questions.ts).
  question: read => read.screen.dialog && codexDialogCard(read.screen.dialog) === 'question' ? codexQuestionScreen(read.screen.dialog, read.questions) : undefined,
  settingsReady: read => !!read.screen.composer?.empty && !read.screen.composer.disabled && !read.screen.composer.popup && !read.screen.composer.shell && !read.screen.busy
    && !read.screen.dialog && !read.screen.panel && !read.screen.view && !read.subagentApprovalReview?.length && !codexLoading(read.screen, !!read.threadId),
  queued: read => pendingTexts(read.screen),
  // While a turn runs, its busy row counts the command running in front too ("1 background terminal running"): the
  // transcript's background terminals count then.
  tasks: read => read.screen.busy ? undefined : read.screen.backgroundTerminals ?? 0,
  display: read => read.display,
  goal: read => codexGoalIndicator(read.screen),
  asyncQuestions: read => read.async,
  // A prompt a rewind put back while Codex's box still holds it; other text there keeps Lectern from sending over it.
  turnControls: (read, memory, controls) => {
    const box = read.screen.composer;
    const restoredDraft = memory?.restoredDraft && box && !box.empty && !read.screen.busy && (box.folded || flat(box.text) === flat(memory.restoredDraft)) ? memory.restoredDraft : undefined;
    const steerOnly = controls.running && !!read.screen.hints?.persistent;
    const sleeping = controls.running && read.screen.hints?.persistent === 'sleeping';
    return { ...controls, ...(restoredDraft && { restoredDraft }), draftOccupied: !!box && !box.empty && !restoredDraft && !read.screen.busy, ...(steerOnly && { steerOnly }), ...(sleeping && { sleeping }) };
  },
};

/** What CodexBackend.readSession read of Codex's screen (tests, and what reads Codex's own fields). */
export const codexRead = (result: Pick<ReadResult, 'cli'>): CodexRead | undefined => result.cli?.kind === 'codex' ? result.cli.read : undefined;
