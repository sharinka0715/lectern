import type { NavigationSessionStatus, SessionStatus } from "../shared/types";
import { agentWords, t, type MessageKey } from '../shared/i18n';
import type { CliKind } from '../shared/cli-kinds';

export function isMessageInputReady(input: {
  status: SessionStatus;
  navigationStatus?: NavigationSessionStatus;
  nativeInputReady?: boolean;
}) {
  if (input.status === "error")
    return input.navigationStatus === "error" && input.nativeInputReady === true;
  return input.status === "idle" &&
    (!input.navigationStatus || input.navigationStatus === "idle");
}

/** The placeholders that name the CLI, in an Antigravity CLI conversation (its own wording). */
const agyPlaceholders: Partial<Record<MessageKey, MessageKey>> = {
  'composer.launching': 'agy.composerLaunching', 'composer.sendWhenReady': 'agy.composerSendWhenReady', 'composer.firstMessage': 'agy.composerFirstMessage',
  'composer.chatPrompt': 'agy.composerChatPrompt', 'composer.handlingTrust': 'agy.composerHandlingTrust', 'composer.waitingPermission': 'agy.composerWaitingPermission',
  'composer.waitingTerminal': 'agy.composerWaitingTerminal', 'composer.workingNoInput': 'agy.composerWorkingNoInput',
};
/** Each CLI's own placeholders in place of the common ones, which name it with `{cli}` and `{assistant}`. */
const cliPlaceholders: Record<CliKind, Partial<Record<MessageKey, MessageKey>>> = { claude: {}, agy: agyPlaceholders, codex: {} };
/** The composer placeholder. A disabled composer always says why; `agent`: the conversation's CLI (Claude Code when absent). */
export function composerPlaceholder(input: Parameters<typeof placeholderKey>[0] & { agent?: CliKind }): string {
  const key = placeholderKey(input), agent = input.agent ?? 'claude';
  return key.startsWith('composer.') ? t(cliPlaceholders[agent][key as MessageKey] ?? key as MessageKey, agentWords(agent)) : key;
}
function placeholderKey(input: {
  workspace: boolean; sessionId: boolean; snapshot: boolean; paneId: boolean;
  canSend: boolean; inTurn: boolean; compacting?: boolean; steerOnly?: boolean; sleeping?: boolean; terminalLocked: boolean; draftOccupied: boolean;
  settingBusy: boolean; trustBusy: boolean; questionBusy: boolean; rewind: boolean; busy: boolean; permission?: boolean;
  status: SessionStatus; navigationStatus?: NavigationSessionStatus;
  /** A new chat with nothing started yet; the folder still being read; its launch. */
  draft?: boolean; folderResolving?: boolean; launching?: boolean; pendingFirst?: boolean;
  /** Why nothing can start on this machine (it lacks tmux or Claude Code). */
  hostBlocked?: string;
}): string {
  if (!input.workspace) return 'composer.addFolderToStart';
  if (input.hostBlocked) return input.hostBlocked;
  if (input.launching) return 'composer.launching';
  if (input.pendingFirst) return input.status === "waiting" || input.navigationStatus === "waiting"
    ? 'composer.sendAfterPrompt' : 'composer.sendWhenReady';
  if (input.folderResolving) return 'composer.readingFolder';
  if (input.draft) return 'composer.firstMessage';
  if (!input.sessionId) return 'composer.chooseChat';
  if (!input.snapshot) return 'composer.loadingChat';
  if (!input.paneId) return 'composer.resumeToContinue';
  if (input.terminalLocked) return 'composer.terminalTakenOver';
  if (input.draftOccupied) return 'composer.draftInTerminal';
  if (input.canSend) return input.compacting ? 'composer.compactingQueue'
    : input.sleeping ? 'composer.sleepingSteer'
    : input.steerOnly ? 'composer.steerOnly'
    : input.inTurn ? 'composer.steerOrQueue' : 'composer.chatPrompt';
  if (input.settingBusy) return 'composer.switchingSetting';
  if (input.trustBusy) return 'composer.handlingTrust';
  if (input.questionBusy) return 'composer.submittingAnswer';
  if (input.permission) return 'composer.waitingPermission';
  if (input.rewind) return 'composer.rewindOpen';
  if (input.busy) return 'composer.previousAction';
  if (input.status === "connecting") return 'composer.syncing';
  if (input.status === "waiting" || input.navigationStatus === "waiting") return 'composer.waitingTerminal';
  if (input.status === "error") return 'composer.sessionError';
  if (input.status === "offline") return 'composer.notRunning';
  if (input.status === "working" || input.navigationStatus === "working") return 'composer.workingNoInput';
  return 'composer.noInput';
}
