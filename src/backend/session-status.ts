import { classifySessionScreen, isEditorRule, stripTerminalEscapes } from '../core/screen';
import { countsSummary } from '../core/background-work';
import { parseGoalIndicator } from '../core/goal-screen';
import { isIdleEmptyComposer } from '../core/settings-screen';
import { btwMainWorking, readBtw } from '../core/btw-screen';
import type { NativePresence } from './native-presence';
import type { NavigationSessionStatus } from '../shared/types';
import { t } from '../shared/i18n';

export interface PaneStatusEvidence {
  id: string;
  active: boolean;
  dead: boolean;
  deadStatus?: number;
  deadSignal?: string;
  native?: NativePresence;
  identityError?: string;
}
export interface ViewportObservation { screen?: string; styled?: string; error?: string }
export interface NavigationStatus { status: NavigationSessionStatus; statusDetail?: string; background?: string; goalActive?: boolean }

/** Claude Code 2.1.348+ lists running monitors and background/scheduled tasks in the footer under the composer
 * ("⏵⏵ accept edits on · 1 monitor · …" / "· 2 background tasks · …"): fallback when native presence still says idle. */
function claudeFooterBackground(screen: string | undefined): string | undefined {
  if (!screen) return;
  const lines = stripTerminalEscapes(screen).split('\n');
  while (lines.length && !lines.at(-1)!.trim()) lines.pop();
  let bottom = -1;
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 8); i--) {
    if (isEditorRule(lines[i])) { bottom = i; break; }
  }
  if (bottom < 0) return;
  for (const line of lines.slice(bottom + 1, bottom + 4)) {
    const monitors = /·\s*(\d+)\s+monitors?\b/iu.exec(line);
    if (monitors && Number(monitors[1]) > 0) return countsSummary({ shells: 0, agents: 0, monitors: Number(monitors[1]), workflows: 0 });
    const tasks = /·\s*(\d+)\s+(?:background|scheduled)\s+tasks?\b/iu.exec(line);
    if (tasks && Number(tasks[1]) > 0) return t('backend.backgroundShell');
  }
}

/** Claude Code's /btw panel stands in for its input box (btw-screen.ts): the "dialog open" its own
 * record then says is no dialog waiting for the user. A dialog behind the panel still waits. */
export function btwPresence(native: NativePresence | undefined, screen: string | undefined): NativePresence | undefined {
  return native?.status === 'waiting' && native.waitingFor === 'dialog open' && screen && readBtw(screen)
    ? { ...native, status: 'idle', waitingFor: undefined } : native;
}

/** Navigation cannot infer active work from mere process existence or old JSONL. */
export function paneNavigationStatus(pane: PaneStatusEvidence | undefined, observation?: ViewportObservation): NavigationStatus {
  if (!pane) return { status: 'history' };
  if (pane.dead) {
    if (pane.deadSignal && pane.deadSignal !== '0') return { status: 'error', statusDetail: t('backend.signalExit', { signal: pane.deadSignal }) };
    if (pane.deadStatus !== undefined && pane.deadStatus !== 0) return { status: 'error', statusDetail: t('backend.abnormalExit', { code: pane.deadStatus }) };
    return { status: 'history', statusDetail: t('backend.processEnded') };
  }
  if (pane.identityError) return { status: 'unknown', statusDetail: pane.identityError };
  const screen = observation?.screen;
  let classified = screen === undefined ? undefined : classifySessionScreen(screen);
  // The panel's own "Answering…" is not the reply: that runs on above it, if at all.
  const btw = screen ? readBtw(screen) : undefined;
  if (btw) classified = btwMainWorking(screen!, btw) ? { status: 'working', detail: t('core.generating') } : { status: 'idle', detail: t('backend.btwPanelOpen') };
  const native = btwPresence(pane.native, screen);
  if (screen && classified?.status === 'unknown' && observation?.styled && isIdleEmptyComposer(screen, observation.styled))
    classified = { status: 'idle', detail: t('core.waitingMessage') };
  if (classified?.status === 'error') return { status: 'error', statusDetail: classified.detail };
  if (!pane.active) return { status: 'unknown', statusDetail: t('backend.paneWithoutClaude') };
  const goalActive = !!screen && parseGoalIndicator(screen)?.state === 'active';
  const withGoal = (result: NavigationStatus): NavigationStatus => goalActive ? { ...result, goalActive: true } : result;
  switch (native?.status) {
    case 'waiting': return withGoal({ status: 'waiting', statusDetail: native.waitingFor ? t('backend.waitingFor', { what: native.waitingFor }) : t('backend.waitingInput') });
    case 'busy':
      // Claude Code also reports busy after its reply while background subagents
      // or workflows run; its screen then shows the empty prompt again.
      if (classified?.status === 'idle') return withGoal({ status: 'idle', statusDetail: t('backend.repliedCanType'), background: t('backend.backgroundAgents') });
      return withGoal({ status: 'working', statusDetail: t('backend.processingRequest') });
    case 'shell':
    case 'idle':
      // A concrete dialog/error can appear before delayed native state catches up.
      if (classified?.status === 'waiting' || classified?.status === 'working') return withGoal({ status: classified.status, statusDetail: classified.detail });
      // "shell": idle, with background shells still running.
      if (native.status === 'shell') return withGoal({ status: 'idle', statusDetail: t('backend.repliedCanType'), background: t('backend.backgroundShell') });
      const footerBackground = claudeFooterBackground(screen);
      return withGoal(footerBackground ? { status: 'idle', statusDetail: t('backend.repliedCanType'), background: footerBackground }
        : { status: 'idle', statusDetail: t('backend.claudeIdle') });
  }
  if (observation?.error) return { status: 'unknown', statusDetail: observation.error };
  if (!classified) return { status: 'unknown', statusDetail: t('backend.statusUnread') };
  return withGoal({ status: classified.status, statusDetail: classified.detail });
}
