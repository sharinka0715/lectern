import { useEffect, useMemo, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import { Bot, CalendarClock, Radio, Terminal } from 'lucide-react';
import type { ActivityKind } from '../shared/activity';
import { Tally } from './ActivityPanel';
import type { ChatFeed } from './side-feed';
import { states, useSubagentFiles } from './SubagentDetail';
import { TASK_KINDS, taskEntries, type TaskEntry, type TaskGroups } from './task-entries';
import { agentWords, t } from '../shared/i18n';
import './task-column.css';

const groupLabels = { agent: 'activity.kindAgent', shell: 'activity.kindShell', monitor: 'activity.kindMonitor', schedule: 'activity.kindSchedule' } as const;
/** Each kind's icon: its group's here, its tab's in the side panel (SideGroup.tsx). */
export const activityIcons = { agent: Bot, shell: Terminal, monitor: Radio, schedule: CalendarClock } as const;
const groupIcons = activityIcons;

/** Whether `id` (a task tab's) names this row: its key, or a subagent's agent ID once that key changed. */
export const isTask = (entry: TaskEntry, id: string) => entry.key === id || !!entry.agent?.agentId && id === 'agent:' + entry.agent.agentId;
export const findTask = (groups: TaskGroups, id: string) => TASK_KINDS.flatMap(kind => groups[kind]).find(entry => isTask(entry, id));

/** A conversation's tasks by kind, its subagents' files listed while it is on screen (older Claude Code versions). */
export function useTaskGroups(feed: ChatFeed | undefined, live: boolean): TaskGroups {
  const items = useMemo(() => feed?.items ?? [], [feed?.items]);
  const agents = items.filter(item => item.kind === 'agent');
  const agentsKey = agents.map(item => `${item.id}:${item.taskId ?? ''}:${item.status}:${item.resumes ?? 0}`).join(',');
  const files = useSubagentFiles(feed?.owner.workspaceId ?? '', feed?.owner.sessionId ?? '', agentsKey,
    agents.some(item => item.status === 'running' && !item.taskId), live && !!feed && !feed.listed);
  return useMemo(() => taskEntries(items, files), [items, files]);
}

export interface TaskOpen { keep?: boolean; beside?: boolean }
interface Props {
  feed: ChatFeed;
  groups: TaskGroups;
  /** Rows whose tabs show now (marked current). */
  shown(entry: TaskEntry): boolean;
  /** Changes when the activity card asks for a kind (在侧栏打开): its group scrolls into view and takes the focus. */
  reveal?: { kind: ActivityKind; token: number };
  onOpen(entry: TaskEntry, how: TaskOpen): void;
}

/**
 * A conversation's 活动 tab (UI v3, T03 and V03): its subagents, background shells, monitors and schedules by kind, as
 * tree rows. A click previews a task in its own tab, a double click or Enter keeps it, Space previews it and keeps the
 * focus here, Ctrl/⌘ + click opens it in the other group.
 */
export function ActivityList({ feed, groups, shown, reveal, onOpen }: Props) {
  const words = agentWords(feed.workspace.agent);
  const list = useRef<HTMLDivElement>(null);
  const listed = TASK_KINDS.filter(kind => groups[kind].length);
  useEffect(() => {
    if (!reveal) return;
    const section = list.current?.querySelector<HTMLElement>(`.task-group[data-kind="${reveal.kind}"]`);
    section?.scrollIntoView({ block: 'nearest' });
    section?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
  }, [reveal?.token]); // eslint-disable-line react-hooks/exhaustive-deps
  const ownerName = (entry: TaskEntry) => entry.item?.subagent && (entry.item.subagent.title ?? entry.item.subagent.id);
  const click = (entry: TaskEntry) => (event: MouseEvent) => { if (event.button === 0) onOpen(entry, { beside: event.ctrlKey || event.metaKey }); };
  const key = (entry: TaskEntry) => (event: KeyboardEvent) => {
    if (event.key === 'Enter') { event.preventDefault(); onOpen(entry, { keep: true }); }
    else if (event.key === ' ') { event.preventDefault(); onOpen(entry, {}); }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const rows = [...list.current?.querySelectorAll<HTMLButtonElement>('button[data-task-key]') ?? []];
      rows[rows.indexOf(event.currentTarget as HTMLButtonElement) + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
    }
  };
  if (!listed.length) return <div className="task-column-list" data-task-column data-empty><p className="subagent-note">{t('activity.taskNone')}</p></div>;
  return <div ref={list} className="task-column-list" data-task-column aria-label={t('activity.taskList')}>
    {listed.map(kind => {
      const Icon = groupIcons[kind];
      return <section key={kind} className="task-group" data-kind={kind} aria-label={t(groupLabels[kind])}>
        <h3><Icon size={12} aria-hidden="true" /><span className="task-group-label">{t(groupLabels[kind])}</span><Tally items={groups[kind]} /></h3>
        <ul>{groups[kind].map(row => <li key={row.key}>
          <button type="button" aria-current={shown(row)} data-task-key={row.key} data-kind={kind} data-agent-id={row.agent?.agentId} data-state={row.status}
            data-subagent-id={row.item?.subagent?.id}
            title={[row.title, row.note, row.progress && t('activity.progressNow', { ...words, label: row.progress }),
              ownerName(row) && t('activity.startedBySubagent', { title: ownerName(row)! })].filter(Boolean).join('\n')}
            onClick={click(row)} onDoubleClick={() => onOpen(row, { keep: true })} onKeyDown={key(row)}
            onAuxClick={event => { if (event.button === 1) { event.preventDefault(); onOpen(row, { keep: true }); } }}>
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
  </div>;
}
