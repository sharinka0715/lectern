import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RewindEnabledContext, RewindHandlerRefContext } from "./rewind-scope";
import { ScrollHold } from './scroll-hold';
import { useLocale } from './i18n';
import { ReplyCwd, useArtifactResolutions, useArtifactScope } from "./ArtifactReferenceScope";
import { showContextMenu } from "./ContextMenu";
import { messageMenu, toolMenu } from "./message-menus";
import { ArtifactMarkdown, FileLink, LinkedToolText, LinkedUserText } from "./ArtifactLinks";
import { isRelativePath, pathBasename, pathFromCwd, type OpenPath } from "./artifact-paths";
import { AttachmentImage } from './ChatImage';
import { MessageAttachmentCards, MessageFileChip } from './AttachmentCards';
import { confirmFile, isAttachedPath, isChipPath } from './attachment-registry';
import { confirmsMention, messageFileLayout, samePath } from '../shared/attachments';
import { mentionCandidates } from './composer-chips';
import { AnsweredQuestionCard } from './AnsweredQuestionCard';
import { CodexAsyncContext, asyncAsked, asyncQuestionState, type CodexAsyncScope } from './codex-async-scope';
import { ReviewCard } from './ReviewCard';
import { activityExcerpt, processSummary, replyMarkdown, replyParts, summarizeActivities, toolDisplayState, type Activity, type LineChanges, type ReplyPart, type ToolActivity, type ToolActivityCache } from './reply-activities';
import { sameValue } from './stable-messages';
import './reply-activities.css';
import { EditDiff } from "./EditDiff";
import { ToolInput } from "./ToolInput";
import { Check, ChevronRight, Clock, Copy, CornerDownLeft, Mail, Paperclip, SquareTerminal, Terminal } from "lucide-react";
import { liveShellDuration } from '../shared/activity';
import type { ChatMessage, GoalEvent, MessageAttachment, PeerMessage } from "../shared/types";
import { reportActionError } from "./diagnostics";
import type { ReplyDetail } from "./desktop-state";
import { assistantName, formatNumber, t } from '../shared/i18n';
import { CLI_DISPLAY, useAgent, useAgentWords } from './agents';
import { agentMarks } from './agent-marks';
import { goalDurationText } from './GoalStatus';
import { TurnTimingLabel, turnDurationText } from './TurnTiming';
import { answerText } from '../shared/reply-process';
import { LiveShellOutput } from './LiveShellCard';
import { ShellOutput, ShellPrompt, shellOutputText } from './ShellRunView';

function ChangeCount({ changes, partial }: { changes?: LineChanges; partial?: boolean }) {
  if (!changes || !changes.added && !changes.removed) return null;
  return <span className="activity-changes" title={t(partial ? 'chat.partialChanges' : 'chat.appliedLines')}>
    {partial && <span>{t('chat.known')}</span>}
    {!!changes.added && <span className="activity-added">+{changes.added}</span>}
    {!!changes.removed && <span className="activity-removed">−{changes.removed}</span>}
  </span>;
}

const ToolCall = memo(function ToolCall({ row, compact, onOpenPath, grouped = false }: { row: ToolActivity; compact: boolean; onOpenPath: OpenPath; grouped?: boolean }) {
  const [open, setOpen] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);
  const scope = useArtifactScope();
  const { tool, file, subject, changes } = row;
  const state = toolDisplayState(tool);
  const sleepingWait = tool.name === 'Sleep' && state === 'pending';
  const stateLabel = sleepingWait ? t('chat.stateSleeping') : t(({ error: 'chat.stateError', pending: 'chat.statePending', completed: 'chat.stateCompleted', discussion: 'chat.stateDiscussion', cancelled: 'chat.stateCancelled',
    interrupted: 'chat.stateInterrupted', incomplete: 'chat.stateIncomplete' } as const)[state]);
  const showDiff = row.category === 'write' && (tool.name !== 'Write' || !!tool.editPatch);
  // Paths in the call are from the directory it was made in; in its result, from where the command left it.
  const menuFile = file && tool.cwd?.startsWith('/') ? pathFromCwd(tool.cwd, file) : file;
  return <ReplyCwd cwd={tool.cwd}><details ref={details} className={`tool-block${compact ? ' activity-row' : ''}`} data-tool-id={tool.id} data-tool-name={tool.name} data-tool-state={sleepingWait ? 'sleeping' : state}
    onToggle={event => setOpen(event.currentTarget.open)}
    onContextMenu={event => showContextMenu(event, toolMenu(event, tool, { file: menuFile, open, toggle: () => { if (details.current) details.current.open = !details.current.open; },
      onOpenPath, workspaceId: scope?.workspaceId }), tool.name)}>
    <summary title={tool.name}>
      {!compact && <Terminal size={14} />}
      <span className="activity-verb">{compact ? row.verb : tool.name}</span>
      {file && <span className="activity-subject" title={file}><FileLink path={file} onOpen={onOpenPath}>{pathBasename(file)}</FileLink></span>}
      {subject && <span className="activity-subject">{activityExcerpt(subject)}</span>}
      <ChangeCount changes={changes} />
      {(!compact || state !== 'completed') && <span className="tool-state">{stateLabel}</span>}
      <ChevronRight size={13} aria-hidden="true" />
    </summary>
    {open && <div className="tool-detail">
      {showDiff ? <EditDiff tool={tool} onOpenPath={onOpenPath} /> : <ToolInput tool={tool} onOpen={onOpenPath} />}
      {tool.result !== undefined && tool.result.trim() !== '' && <div className="tool-output" data-error={tool.isError || undefined}>
        <div className="tool-detail-label">{t(tool.isError ? 'chat.error' : 'chat.result')}</div>
        <ReplyCwd cwd={tool.resultCwd ?? tool.cwd}><LinkedToolText text={tool.result} onOpen={onOpenPath} /></ReplyCwd>
      </div>}
    </div>}
  </details>{state === 'pending' && !grouped && <LiveShellOutput toolId={tool.id} />}</ReplyCwd>;
});

function TaskNotification({ text, onOpenPath }: { text: string; onOpenPath: OpenPath }) {
  const [open, setOpen] = useState(false);
  const headline = text.trimStart().split('\n', 1)[0];
  return <details className="tool-block activity-row task-notice" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span className="activity-verb">{t('chat.taskNotice')}</span><span className="activity-subject">{activityExcerpt(headline)}</span><ChevronRight size={13} aria-hidden="true" /></summary>
    {open && <div className="task-notice-content"><LinkedToolText text={text} onOpen={onOpenPath} /></div>}
  </details>;
}

const goalVerbs = { set: 'chat.goalSet', 'not-met': 'chat.goalNotMet', met: 'chat.goalMet', failed: 'chat.goalFailed', cleared: 'chat.goalCleared',
  paused: 'chat.goalPaused', resumed: 'chat.goalResumed', retry: 'chat.goalRetry', checkin: 'chat.goalCheckin' } as const;
function checkinText(goal: GoalEvent) {
  const summary = goal.notice ?? '';
  const text = t(/no longer running/u.test(summary) ? 'chat.goalCheckinStopped' : /continuing after/u.test(summary) ? 'chat.goalCheckinRetry' : 'chat.goalCheckinRunning');
  return goal.minutes !== undefined && !/continuing after/u.test(summary) ? `${text} · ${t('chat.goalCheckinFor', { minutes: goal.minutes })}` : text;
}
/** Claude Code's native /goal in the chat (core/goal-records.ts): set, each check, the end, Claude Code's
 * own notices and check-ins, as rows like a background task's notice that open to the details. */
function GoalNotice({ goal }: { goal: GoalEvent }) {
  const words = useAgentWords();
  const [open, setOpen] = useState(false);
  const verb = goal.kind === 'not-met' && (goal.count ?? 1) > 1 ? t('chat.goalNotMetTimes', { count: goal.count! }) : t(goalVerbs[goal.kind]);
  const stats = goal.kind === 'met' || goal.kind === 'failed' ? [goal.durationMs !== undefined && goalDurationText(goal.durationMs),
    goal.iterations !== undefined && t('telemetry.goalTurns', { n: goal.iterations }), goal.tokens !== undefined && t('telemetry.goalTokens', { tokens: formatNumber(goal.tokens) })].filter(Boolean).join(' · ') : '';
  const subject = goal.kind === 'set' || goal.kind === 'cleared' && !goal.notice ? goal.condition : goal.kind === 'checkin' ? checkinText(goal)
    : goal.kind === 'met' ? stats || goal.reason : goal.kind === 'paused' || goal.kind === 'resumed' || goal.kind === 'retry' || goal.kind === 'cleared' ? goal.notice : goal.reason ?? goal.condition;
  const reasons = goal.reasons ?? (goal.reason !== undefined ? [goal.reason] : []);
  return <details className="tool-block activity-row task-notice goal-notice" data-goal-event={goal.kind} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><span className="activity-verb">{verb}</span>{subject && <span className="activity-subject">{activityExcerpt(subject)}</span>}<ChevronRight size={13} aria-hidden="true" /></summary>
    {open && <div className="task-notice-content goal-notice-content">
      {goal.condition && <p>{t('chat.goalCondition', { condition: goal.condition })}</p>}
      {goal.kind === 'not-met' && reasons.length > 1 ? <ol>{reasons.map((reason, i) => <li key={i}>{reason}</li>)}</ol>
        : reasons.length > 0 && <p>{t('chat.goalReason', { reason: reasons[0] })}</p>}
      {stats && goal.kind === 'failed' && <p>{stats}</p>}
      {goal.notice && <p lang="en">{t('chat.goalNative', { ...words, notice: goal.notice })}</p>}
      {!!goal.tasks?.length && <><p>{t('chat.goalTasks')}</p><ul>{goal.tasks.map((task, i) => <li key={i}><code>{task}</code></li>)}</ul></>}
    </div>}
  </details>;
}

const PeerDelivery = memo(function PeerDelivery({ peer, compact }: { peer: PeerMessage; compact: boolean }) {
  const label = t(({ agent: 'chat.peerAgent', handback: 'chat.peerHandback', session: 'chat.peerSession', coordinator: 'chat.peerCoordinator' } as const)[peer.source]);
  const notice = peer.unverified && <span className="peer-unverified">{t('chat.unverifiedSource')}</span>;
  if (!compact) return <aside className="peer-delivery" data-peer-source={peer.source} data-peer-id={peer.id}>
    <header><Mail size={14} />{label}{peer.sender && <strong>{peer.sender}</strong>}{notice}</header>
    <div>{peer.text}</div>
  </aside>;
  return <details className="tool-block activity-row" data-peer-source={peer.source} data-peer-id={peer.id}>
    <summary><span className="activity-verb">{label}</span><span className="activity-subject">{peer.sender || activityExcerpt(peer.text)}</span>{notice}<ChevronRight size={13} aria-hidden="true" /></summary>
    <div className="tool-detail activity-peer-body">{peer.text}</div>
  </details>;
});

/** Reasoning folded as in Claude Code ("Thought for Ns"); the text opens on demand. */
const ThoughtRow = memo(function ThoughtRow({ row, onOpenPath }: { row: ToolActivity; onOpenPath: OpenPath }) {
  const words = useAgentWords(), html = CLI_DISPLAY[useAgent()].replyHtml;
  const [open, setOpen] = useState(false);
  return <details className="tool-block activity-row thought-row" data-tool-id={row.tool.id} data-thought
    onToggle={event => setOpen(event.currentTarget.open)}>
    <summary title={t('chat.thinkingTitle', words)}><span className="activity-verb">{t('chat.verbThink')}</span>
      {row.subject && <span className="activity-subject">{row.subject}</span>}<ChevronRight size={13} aria-hidden="true" /></summary>
    {open && <div className="tool-detail thought-text"><div className="markdown"><ReplyCwd cwd={row.tool.cwd}><ArtifactMarkdown onOpen={onOpenPath} text={row.tool.result ?? ''} html={html} /></ReplyCwd></div></div>}
  </details>;
});

const ActivityRow = memo(function ActivityRow({ row, compact, onOpenPath, grouped }: { row: Activity; compact: boolean; onOpenPath: OpenPath; grouped?: boolean }) {
  if (row.kind === 'tool' && row.category === 'thought') return <ThoughtRow row={row} onOpenPath={onOpenPath} />;
  return row.kind === 'tool' ? <ToolCall row={row} compact={compact} onOpenPath={onOpenPath} grouped={grouped} /> : <PeerDelivery peer={row.peer} compact={compact} />;
});

function sameActivityRows(a: readonly Activity[], b: readonly Activity[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x === y) continue;
    if (x.kind !== y.kind || x.key !== y.key || x.kind === 'tool') return false;
    if (x.peer !== (y as typeof x).peer && !sameValue(x.peer, (y as typeof x).peer)) return false;
  }
  return true;
}

const ActivityGroup = memo(function ActivityGroup({ rows, onOpenPath }: { rows: Activity[]; onOpenPath: OpenPath; locale: string }) {
  const { labels, pending, failed, interrupted, incomplete, changes, partialChanges } = summarizeActivities(rows);
  const label = labels.join(t('sidebar.ariaJoin'));
  const status = [failed && t('chat.failedCount', { count: failed }), pending && t('chat.pendingCount', { count: pending }),
    interrupted && t('chat.interruptedCount', { count: interrupted }), incomplete && t('chat.incompleteCount', { count: incomplete })].filter(Boolean).join(' · ');
  // A running foreground command stays visible below the collapsed summary.
  return <><details className="tool-block tool-group activity-group"
    data-tool-state={failed ? 'error' : pending ? 'pending' : interrupted ? 'interrupted' : incomplete ? 'incomplete' : 'completed'}>
    <summary><span className="activity-label" title={label}>{label}</span>{status && <span className="tool-state">{status}</span>}
      <ChangeCount changes={changes} partial={partialChanges} /><ChevronRight size={13} aria-hidden="true" /></summary>
    <div className="activity-rows">{rows.map(row => <ActivityRow key={row.key} row={row} compact onOpenPath={onOpenPath} grouped />)}</div>
  </details>{rows.map(row => row.kind === 'tool' && toolDisplayState(row.tool) === 'pending' && <LiveShellOutput key={row.key} toolId={row.tool.id} />)}</>;
}, (prev, next) => prev.onOpenPath === next.onOpenPath && prev.locale === next.locale && sameActivityRows(prev.rows, next.rows));

type ProcessPart = Extract<ReplyPart, { kind: 'process' }>;
/** Antigravity CLI: the work before an answer (ChatMessage.processes) under one row, how long it took and how many tools
 * it called, opened on demand (folded when the answer comes; while it runs it shows as it is). Its parts stay in the
 * page while folded, so the search finds them and opens it (conversation-search.ts foldsAround). Not a `.tool-block`:
 * its narration is reply text, also for "body only". */
function ProcessFold({ part, open, onToggle, children }: { part: ProcessPart; open: boolean; onToggle: (index: number, open: boolean) => void; children: ReactNode }) {
  const { tools, questions, durationMs, labels, failed, interrupted, incomplete } = useMemo(() => processSummary(part), [part]);
  const stats = [durationMs !== undefined && t('chat.turnWorked', { time: turnDurationText(durationMs) }),
    (tools > 0 || !questions) && t('chat.processTools', { count: tools }), questions > 0 && t('chat.processQuestions', { count: questions })].filter(Boolean);
  const status = [failed && t('chat.failedCount', { count: failed }), interrupted && t('chat.interruptedCount', { count: interrupted }),
    incomplete && t('chat.incompleteCount', { count: incomplete })].filter(Boolean).join(' · ');
  const title = [labels.join(t('sidebar.ariaJoin')), durationMs !== undefined && t('chat.processTimeNote')].filter(Boolean).join('\n');
  const hold = useContext(ScrollHold);
  return <details className="process-fold" data-process-fold={part.index} data-tool-state={failed ? 'error' : undefined} open={open}
    onToggle={event => onToggle(part.index, event.currentTarget.open)}>
    <summary title={title} onClick={event => hold(event.currentTarget)}>
      <span className="process-fold-text"><span className="process-fold-label">{t('chat.processLabel')}</span>{stats.map(stat => ` · ${stat}`).join('')}</span>
      {status && <span className="tool-state">{status}</span>}
      <ChevronRight size={13} aria-hidden="true" />
    </summary>
    <div className="process-fold-body">{children}</div>
  </details>;
}

type ReplyProps = { message: ChatMessage; onOpenPath: OpenPath; onOpenAttachment: (attachment: MessageAttachment) => void };
/** The fold holds a card of Codex's non-blocking questions with one still open to answer (AsyncQuestionCard.tsx). */
function waitsForAnswer(part: ProcessPart, scope: CodexAsyncScope | undefined): boolean {
  return !!scope && part.parts.some(inner => inner.kind === 'question' && (asyncAsked(inner.tool) ?? [])
    .some(question => asyncQuestionState(scope, inner.tool.id, question).state === 'open'));
}

function ReplyContent({ message, parts, compact, locale, onOpenPath, onOpenAttachment }: ReplyProps & { parts: ReplyPart[]; compact: boolean; locale: string }) {
  const words = useAgentWords(), html = CLI_DISPLAY[useAgent()].replyHtml;
  // A user message shows the files its @-mentions name as chips in their place, like the input box,
  // with its images (and attached files it does not name) in a row above the text. A mention
  // counts when the transcript recorded the file, Lectern attached or knows it, or the reference
  // check finds that very file. Claude Code read a relative mention from its directory then (the
  // prompt's cwd): the file recorded or found there comes first, then the folder's.
  const user = message.role === 'user', workspaceId = useArtifactScope()?.workspaceId;
  // The processes opened (by index): each starts folded; what the reader (or a search) opened stays open while the
  // conversation is shown.
  const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set());
  const asyncScope = useContext(CodexAsyncContext);
  const toggle = useCallback((index: number, open: boolean) => setOpened(current => {
    if (current.has(index) === open) return current;
    const next = new Set(current);
    if (open) next.add(index); else next.delete(index);
    return next;
  }), []);
  const cwd = user ? message.cwds?.[0]?.cwd : undefined;
  const located = useCallback((path: string) => cwd?.startsWith('/') && isRelativePath(path) ? pathFromCwd(cwd, path) : undefined, [cwd]);
  const candidates = useMemo(() => {
    if (!user) return [];
    const files = (message.attachments ?? []).flatMap(file => file.path ? [file.path] : []);
    const attached = (path: string, at = located(path)) => files.some(file => samePath(file, path) || !!at && samePath(file, at));
    const fromCwd = mentionCandidates(message.text, path => !located(path) || attached(path)).map(path => located(path)!);
    return [...fromCwd, ...mentionCandidates(message.text, path => isChipPath(workspaceId, path) || attached(path))];
  }, [user, message.text, message.attachments, workspaceId, located]);
  const found = useArtifactResolutions(candidates);
  const layout = useMemo(() => user ? messageFileLayout(message.text, message.attachments ?? [], path => {
    const at = located(path);
    // Until the check answers, a file there might still come first.
    if (at && !found) return false;
    return at && confirmsMention(at, found?.get(at)) ? at : isChipPath(workspaceId, path) || confirmsMention(path, found?.get(path));
  }, located) : undefined, [user, message.text, message.attachments, workspaceId, found, located]);
  // Their mentions pasted into the input box are chips there too.
  useEffect(() => { if (workspaceId) for (const chip of layout?.chips ?? []) if (!isAttachedPath(chip.path)) confirmFile(workspaceId, chip.path); }, [layout, workspaceId]);
  // A `!` command: the prompt is the command; the reply starts with what it printed (or that it runs).
  if (user && message.shell) return <ShellPrompt command={message.shell.command} onOpen={onOpenPath} />;
  const shell = !user && message.shell
    && <ShellOutput key="shell" shell={message.shell} running={message.status === 'streaming' && message.shell.stdout === undefined} />;
  // A stand-in: the reply's first block that replaces it fades in (content-fade.ts).
  if (!parts.length && message.status === 'streaming' && !shell) return <div className="markdown" data-fade-placeholder>{t('chat.waitingClaude', words)}</div>;
  let offset = 0;
  const render = (part: ReplyPart): ReactNode => {
    // A Codex question still open to answer keeps its fold open (its card would wait there unseen once the answer came).
    if (part.kind === 'process') return <ProcessFold key={part.key} part={part} open={opened.has(part.index) || waitsForAnswer(part, asyncScope)} onToggle={toggle}>{part.parts.map(render)}</ProcessFold>;
    if (part.kind === 'image') return <AttachmentImage key={part.key} attachment={part.attachment} onOpen={onOpenAttachment} />;
    if (part.kind === 'question') return <AnsweredQuestionCard key={part.key} tool={part.tool} />;
    if (part.kind === 'review') return <ReviewCard key={part.key} tool={part.tool} />;
    if (part.kind === 'notice') return part.notice.goal ? <GoalNotice key={part.key} goal={part.notice.goal} />
      : <TaskNotification key={part.key} text={part.notice.text} onOpenPath={onOpenPath} />;
    if (part.kind === 'text' && layout) {
      const start = offset, end = offset += part.text.length;
      const chips = layout.chips.filter(chip => chip.start >= start && chip.end <= end).map(chip => ({ start: chip.start - start, end: chip.end - start,
        node: <MessageFileChip chip={chip} onOpenPath={onOpenPath} onOpenAttachment={onOpenAttachment} /> }));
      return <div key={part.key} className="user-text"><LinkedUserText text={part.text} chips={chips} onOpen={onOpenPath} /></div>;
    }
    if (part.kind === 'text') return <div key={part.key} className={part.thought ? 'markdown reply-thought' : 'markdown'}>
      <ReplyCwd cwd={part.cwd}><ArtifactMarkdown onOpen={onOpenPath} text={part.text} inlineImages html={html} /></ReplyCwd>
    </div>;
    return part.rows.length === 1 ? <ActivityRow key={part.key} row={part.rows[0]} compact={compact} onOpenPath={onOpenPath} />
      : <ActivityGroup key={part.key} rows={part.rows} locale={locale} onOpenPath={onOpenPath} />;
  };
  const content = parts.map(render);
  if (!layout?.row.length) return shell ? <>{shell}{content}</> : content;
  return <><MessageAttachmentCards cards={layout.row} onOpenPath={onOpenPath} onOpenAttachment={onOpenAttachment} />{content}</>;
}

function MessageRewindButton({ uuid, steer, onRewind }: { uuid: string; steer?: boolean; onRewind?: (uuid: string) => void }) {
  const enabled = useContext(RewindEnabledContext);
  const handlerRef = useContext(RewindHandlerRefContext);
  const trigger = onRewind ?? (enabled ? handlerRef.current : undefined);
  if (!trigger) return null;
  return <button type="button" className="message-rewind" disabled={steer}
    title={t(steer ? 'codexCommands.rewindSteerReason' : 'chat.rewindHereTitle')}
    onClick={() => trigger(uuid)}><CornerDownLeft size={13}/>{t('chat.rewindHere')}</button>;
}

/** Memoized: a long conversation renders again on every key typed and every snapshot; a message renders only
 * when its object changes (unchanged messages keep theirs, stable-messages.ts) or its options do. */
export const MessageDisplay = memo(function MessageDisplay({ message, replyDetail, showThinkingAsText, sleeping, sleepDurationMs, onOpenPath, onOpenAttachment, onRewind, onQuote }: ReplyProps & {
  replyDetail: ReplyDetail;
  showThinkingAsText: boolean;
  sleeping?: boolean;
  sleepDurationMs?: number;
  onRewind?: (uuid: string) => void;
  onQuote?: (text: string) => void;
}) {
  const agent = useAgent();
  const [copied, setCopied] = useState(false);
  const scope = useArtifactScope();
  const rewindRef = useContext(RewindHandlerRefContext);
  const isUser = message.role === "user";
  const compact = replyDetail === 'compact';
  // Activity verbs and summaries are written in the current language.
  const locale = useLocale();
  const showThoughts = !isUser && showThinkingAsText;
  const toolCache = useRef<ToolActivityCache>({ locale, entries: new Map() });
  // ReplyContent shows a user message's files as chips and cards, leaving only inline images here.
  const parts = useMemo(() => {
    if (toolCache.current.locale !== locale) toolCache.current = { locale, entries: new Map() };
    const result = replyParts(isUser ? { ...message, attachments: message.attachments?.filter(file => file.image && !file.path) } : message,
      compact, showThoughts, toolCache.current);
    if (toolCache.current.entries.size > message.tools.length * 2 + 64) {
      const live = new Set(message.tools.map(tool => tool.id));
      for (const id of toolCache.current.entries.keys()) if (!live.has(id)) toolCache.current.entries.delete(id);
    }
    return result;
  }, [message, message.text, message.attachments, isUser, compact, showThoughts, locale]);
  // A `!` command's reply copies what it printed, then the model's answer to it (if any).
  // With its processes folded (Antigravity CLI), the reply copies and quotes its answers (answerText): the text it shows.
  const markdown = useMemo(() => [!isUser && message.shell ? shellOutputText(message.shell) : '', showThoughts ? replyMarkdown(parts) : answerText(message)]
    .filter(Boolean).join('\n\n'), [showThoughts, parts, message, isUser]);
  const files = isUser ? undefined : message.attachments?.filter(ref => !ref.image);
  async function copy() {
    try {
      await window.desktop.copyText(markdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch (error) {
      reportActionError(error, "复制回复失败");
      /* The selectable text remains available when clipboard access is unavailable. */
    }
  }
  // A reply is headed by its CLI's mark; a shell command's output, a peer conversation or a notice keeps the terminal.
  const reply = message.role === 'assistant' && !(message.peerMessages?.length && !message.text && !message.tools.length)
    && !(message.shell && !message.text && !message.tools.length);
  return (
    <article
      className={`message message-${message.role}`}
      data-message-id={message.id}
      data-source={message.source}
      data-role={message.role}
      data-process-folds={CLI_DISPLAY[agent].processFolds && !isUser ? '' : undefined}
      onContextMenu={event => showContextMenu(event, messageMenu(event, message, { markdown, workspaceId: scope?.workspaceId, onOpenPath, onRewind: onRewind ?? rewindRef.current, onQuote }), t('chat.messageActions'))}
    >
      {!isUser && (
        <div className="message-heading" data-reply={reply || undefined}>
          <span className="assistant-symbol" aria-hidden="true" data-agent={reply ? agent : undefined}>
            {reply ? <img src={agentMarks[agent]} alt="" draggable={false} /> : <SquareTerminal size={17} strokeWidth={1.7} />}
          </span>
          <strong>
            {message.peerMessages?.length && !message.text && !message.tools.length ? t('chat.peerConversation')
              : message.shell && !message.text && !message.tools.length ? t('chat.shellHeading') : message.role === 'assistant' ? assistantName(agent) : t('chat.sessionNotice')}
          </strong>
          {message.source === "preview" && (
            <span className="preview-label">
              <span className="mini-dot" />
              {t('chat.livePreview')}
            </span>
          )}
        </div>
      )}
      <div className="message-content">
        <ReplyContent message={message} parts={parts} compact={compact} locale={locale} onOpenPath={onOpenPath} onOpenAttachment={onOpenAttachment} />
        {message.interrupted && <p className="message-interrupted">{t('chat.interrupted')}</p>}
        {!!files?.length && <div className="artifact-attachments">
          {files.map(ref => ref.path
            ? <FileLink key={ref.id} path={ref.path} onOpen={onOpenPath} explicit><Paperclip size={13} />{ref.name}</FileLink>
            : <button type="button" key={ref.id} className="artifact-link" title={t('chat.openFile', { name: ref.name })}
              onClick={() => onOpenAttachment(ref)}><Paperclip size={13} />{ref.name}</button>)}
        </div>}
      </div>
      {isUser && message.rewindUuid && <MessageRewindButton uuid={message.rewindUuid} steer={message.steer} onRewind={onRewind} />}
      {!isUser && (markdown || message.timing || (message.status === "streaming" && sleeping)) && (
        <div className="message-footer">
          {message.status === "streaming" && (sleeping ? (
            <span className="stream-label stream-label-sleeping">
              <Clock size={12} className="sleep-icon" aria-hidden="true" />
              {sleepDurationMs && liveShellDuration(sleepDurationMs) ? `${t('chat.sleeping')} · ${liveShellDuration(sleepDurationMs)}` : t('chat.sleeping')}
            </span>
          ) : (
            <span className="stream-label">
              <span className="pulse-dot" />
              {t('chat.replying')}
            </span>
          ))}
          {markdown && <button
            className="icon-button copy-button"
            onClick={copy}
            title={t('chat.copyReply')}
            aria-label={t('chat.copyReply')}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </button>}
          {message.timing && <TurnTimingLabel timing={message.timing} />}
        </div>
      )}
    </article>
  );
});
