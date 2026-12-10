import { Check, CircleDashed, CircleEllipsis } from 'lucide-react';
import type { ConversationTask } from '../shared/types';
import './conversation-tasks.css';
import { t } from '../shared/i18n';

const states = {
  completed: { icon: Check, label: 'composer.taskCompleted' },
  in_progress: { icon: CircleEllipsis, label: 'composer.taskInProgress' },
  pending: { icon: CircleDashed, label: 'composer.taskPending' },
} as const;

/** `turn`: a finished turn's list, shown at that turn's end (turn-tasks.ts). */
export function ConversationTaskList({ tasks, turn = false }: { tasks?: ConversationTask[]; turn?: boolean }) {
  if (!tasks?.length) return null;
  return <ol className="conversation-tasks" aria-label={t('composer.taskList')} data-turn-tasks={turn || undefined}>
    {tasks.map(task => {
      const { icon: Icon, label } = states[task.status];
      return <li key={task.id} data-task-status={task.status}>
        <span className="conversation-task-icon" role="img" aria-label={t(label)} title={t(label)}><Icon size={15} aria-hidden="true" /></span>
        <span>{task.title}</span>
      </li>;
    })}
  </ol>;
}
