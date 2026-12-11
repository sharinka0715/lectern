import { useEffect, useMemo, useRef, useState } from 'react';
import { Bot, CalendarClock, ListChecks, Radio, Terminal, X } from 'lucide-react';
import type { ActivityKind, SessionActivity } from '../shared/activity';
import type { ChatView, Workspace } from '../shared/types';
import type { ArtifactTarget } from './ArtifactDrawer';
import type { ReplyDetail } from './desktop-state';
import { Tally } from './ActivityPanel';
import { reportActionError } from './diagnostics';
import { states, SubagentDetail, useSubagentFiles } from './SubagentDetail';
import { shownTask, TASK_KINDS, taskEntries } from './task-entries';
import { TaskOutputDetail } from './TaskOutputDetail';
import { agentWords, t } from '../shared/i18n';
import { usePanelEntrance } from './panel-entrance';
import './task-column.css';

const groupLabels = { agent: 'activity.kindAgent', shell: 'activity.kindShell', monitor: 'activity.kindMonitor', schedule: 'activity.kindSchedule' } as const;
const groupIcons = { agent: Bot, shell: Terminal, monitor: Radio, schedule: CalendarClock } as const;

interface Props {
  workspace: Workspace;
  sessionId: string;
  view: ChatView;
  /** The activity card's subagents, background shells and monitors. */
  items: SessionActivity[];
  /** Claude Code 2.1.310+: `items` has every subagent of the session (core/subagent-status.ts), so their files need no listing. */
  listed?: boolean;
  selected?: string;
  /** The kind the card asked for when it opened the column without naming an entry. */
  kind?: ActivityKind;
  /** Changes when the activity card asks to show (and focus) an entry. */
  focusToken: number;
  replyDetail: ReplyDetail;
  showThinkingAsText: boolean;
  sizeMiB: number;
  onSelect(key: string): void;
  onClose(): void;
  openArtifact(target: ArtifactTarget): void;
}

/**
 * The task column on the right of a pane: the conversation's subagents, background
 * shells and monitors by kind, and the selected one in detail: a subagent's own
 * conversation, or a shell's or monitor's command and output, updated while it runs.
 */
export function TaskColumn(props: Props) {
  const words = agentWords(props.workspace.agent);
  const { workspace, sessionId, view, items } = props;
  const agents = useMemo(() => items.filter(item => item.kind === 'agent'), [items]);
  const agentsKey = agents.map(item => `${item.id}:${item.taskId ?? ''}:${item.status}:${item.resumes ?? 0}`).join(',');
  const files = useSubagentFiles(workspace.id, sessionId, agentsKey, agents.some(item => item.status === 'running' && !item.taskId), !props.listed);
  const groups = useMemo(() => taskEntries(items, files), [items, files]);
  // The one shown stays shown when others start or end, and a subagent keeps its place
  // when loading older history gives it the activity card's key.
  const shownAgent = useRef<string | undefined>(undefined);
  const entry = shownTask(groups, props.selected, shownAgent.current, props.kind);
  useEffect(() => { shownAgent.current = entry?.agent?.agentId; });
  const { onSelect } = props;
  useEffect(() => { if (entry && entry.key !== props.selected) onSelect(entry.key); }, [entry?.key, props.selected, onSelect]); // eslint-disable-line react-hooks/exhaustive-deps
  const [now, setNow] = useState(Date.now);
  const running = items.some(item => item.status === 'running');
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  // The pane's readers keep the last few subagents and outputs until the column closes.
  useEffect(() => () => {
    void window.desktop.releaseSubagents(workspace.id, sessionId, view).catch(error => reportActionError(error, '释放子代理对话失败'));
    void window.desktop.releaseTaskOutputs(workspace.id, sessionId, view).catch(error => reportActionError(error, '释放后台任务输出失败'));
  }, [workspace.id, sessionId, view]);
  const list = useRef<HTMLDivElement>(null);
  // Opening, its content enters from the right; another conversation in the pane is the same column (a new key).
  const column = useRef<HTMLElement>(null);
  usePanelEntrance(column, 'task-column');
  useEffect(() => {
    if (!props.focusToken) return;
    const row = list.current?.querySelector<HTMLButtonElement>('[aria-current="true"]') ?? list.current?.querySelector('button');
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest' });
  }, [props.focusToken]); // eslint-disable-line react-hooks/exhaustive-deps

  const listed = TASK_KINDS.filter(kind => groups[kind].length);
  // A shell a subagent started: that subagent's row, when the column lists it.
  const owner = entry?.item?.subagent && groups.agent.find(row => row.agent?.agentId === entry.item!.subagent!.id);
  const ownerName = (item?: SessionActivity) => item?.subagent && (item.subagent.title ?? item.subagent.id);
  return <aside ref={column} className="task-column" aria-label={t('activity.taskColumn')} data-task-column>
    <header className="task-column-bar">
      <ListChecks size={15} aria-hidden="true" /><span className="task-column-title">{t('activity.taskColumn')}</span>
      {!!items.length && <Tally items={items} align="start" />}
      <button type="button" className="icon-button" aria-label={t('activity.closeTaskColumn')} title={t('activity.closeTaskColumn')} onClick={props.onClose}><X size={15} /></button>
    </header>
    {listed.length ? <div ref={list} className="task-column-list" aria-label={t('activity.taskList')}>
      {listed.map(kind => {
        const Icon = groupIcons[kind];
        return <section key={kind} className="task-group" data-kind={kind} aria-label={t(groupLabels[kind])}>
          <h3><Icon size={12} aria-hidden="true" /><span className="task-group-label">{t(groupLabels[kind])}</span><Tally items={groups[kind]} /></h3>
          <ul>{groups[kind].map(row => <li key={row.key}>
            <button type="button" aria-current={row.key === entry?.key} data-task-key={row.key} data-kind={kind} data-agent-id={row.agent?.agentId} data-state={row.status}
              data-subagent-id={row.item?.subagent?.id}
              title={[row.title, row.note, row.progress && t('activity.progressNow', { ...words, label: row.progress }),
                ownerName(row.item) && t('activity.startedBySubagent', { title: ownerName(row.item)! })].filter(Boolean).join('\n')} onClick={() => props.onSelect(row.key)}>
              <span className="task-dot" data-state={row.status} aria-hidden="true" />
              <span className="task-text">
                <span className="task-name">{row.title}{row.note && <small>{row.note}</small>}</span>
                {row.progress && <span className="task-progress" data-task-progress>{row.progress}</span>}
              </span>
              <span className="task-state" data-awaiting={row.item?.awaitingOwnWork || undefined}>{row.item ? t(row.item.awaitingOwnWork && row.status === 'running' ? 'activity.stateAwaiting' : states[row.status])
                : row.status === 'completed' ? t(states.completed) : t('activity.subagentEarlier')}</span>
            </button>
          </li>)}</ul>
        </section>;
      })}
    </div> : <p className="subagent-note">{t('activity.taskNone')}</p>}
    {entry?.agent && <SubagentDetail entry={entry.agent} now={now} workspace={workspace} sessionId={sessionId} view={view} replyDetail={props.replyDetail}
      showThinkingAsText={props.showThinkingAsText} sizeMiB={props.sizeMiB} openArtifact={props.openArtifact} />}
    {entry?.item && entry.kind !== 'agent' && <TaskOutputDetail key={entry.key} item={entry.item} now={now} workspace={workspace} sessionId={sessionId} view={view}
      openArtifact={props.openArtifact} onOpenSubagent={owner ? () => props.onSelect(owner.key) : undefined} />}
  </aside>;
}
