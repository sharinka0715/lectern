import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Folder, List } from 'lucide-react';
import { liveShellDuration, type LiveShell } from '../shared/activity';
import { t } from '../shared/i18n';

/** Foreground shells still running in this conversation, keyed by tool_use id. */
export const LiveShells = createContext<ReadonlyMap<string, LiveShell>>(new Map());

function ShellCommand({ command }: { command: string }) {
  const firstLine = command.split('\n', 1)[0];
  const multiline = firstLine.length < command.length;
  const [clipped, setClipped] = useState(false);
  const [open, setOpen] = useState(false);
  const line = useRef<HTMLElement>(null);
  const textId = useId();
  const expandable = multiline || clipped;
  const expanded = expandable && open;
  useLayoutEffect(() => {
    const element = line.current;
    if (multiline || !element) return;
    const measure = () => {
      const overflow = element.scrollWidth > element.clientWidth;
      setClipped(overflow);
      if (!overflow) setOpen(false);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [firstLine, multiline, expandable, expanded]);

  const text = <>
    <code ref={line} className="tool-live-command-line" id={expanded ? undefined : textId} aria-hidden={expanded || undefined}>$ {firstLine}</code>
    {expanded && <code className="tool-live-command-full" id={textId}>$ {command}</code>}
  </>;
  if (!expandable) return <div className="tool-live-command">{text}</div>;
  const hint = t(expanded ? 'chat.collapseCommand' : 'chat.expandCommand');
  return <button type="button" className="tool-live-command" aria-expanded={expanded} aria-label={hint} aria-describedby={textId} title={hint}
    onClick={() => setOpen(!open)}>{text}</button>;
}

function LiveShellCard({ toolId, shell }: { toolId: string; shell: LiveShell }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const elapsedMs = shell.startedAt ? Math.max(0, now - Date.parse(shell.startedAt)) : NaN;
  const elapsed = liveShellDuration(elapsedMs);
  const timeout = shell.timeoutMs === undefined ? '' : liveShellDuration(shell.timeoutMs, true);
  const progress = shell.timeoutMs === undefined ? undefined : Math.min(1, (elapsedMs || 0) / shell.timeoutMs);
  const command = shell.command && <ShellCommand command={shell.command} />;
  // Keep the last component visible when the leading portion runs out of room.
  const cwdSplit = shell.cwd?.search(/[/\\][^/\\]+[/\\]*$/u) ?? -1;
  return <div className="tool-live" data-live-tool={toolId} data-live-state={shell.waiting ? 'waiting' : 'running'} role="status"
    aria-label={t(shell.waiting ? 'chat.foregroundWaiting' : 'chat.foregroundRunning')}>
    <div className="tool-live-head">
      <div className="tool-live-row">
        {shell.title ? <span className="tool-live-title">{shell.title}</span> : command}
        {(elapsed || timeout) && <span className="tool-live-time">{elapsed}{timeout && <small>{elapsed && ' / '}{timeout}</small>}</span>}
      </div>
      {shell.title && command}
    </div>
    <div className="tool-live-track" aria-hidden="true">
      {!shell.waiting && <span className={progress === undefined ? 'tool-live-flow' : 'tool-live-fill'}
        style={progress === undefined ? undefined : { width: `${progress * 100}%` }} />}
    </div>
    <div className="tool-live-footer">
      <span className="tool-live-state">{!shell.waiting && <span className="pulse-dot" aria-hidden="true" />}{t(shell.waiting ? 'chat.waitingConfirm' : 'chat.running')}</span>
      {shell.cwd && <span className="tool-live-cwd" title={shell.cwd}>
        <Folder size={13} aria-hidden="true" />
        <span className="tool-live-path">
          {cwdSplit > 0 && <span className="tool-live-path-start">{shell.cwd.slice(0, cwdSplit)}</span>}
          <span className="tool-live-path-end">{shell.cwd.slice(Math.max(0, cwdSplit))}</span>
        </span>
      </span>}
      {shell.lines !== undefined && <span className="tool-live-lines"><List size={13} aria-hidden="true" />{t('chat.outputLines', { count: shell.lines })}</span>}
    </div>
  </div>;
}

export function LiveShellOutput({ toolId }: { toolId: string }) {
  const shell = useContext(LiveShells).get(toolId);
  return shell ? <LiveShellCard key={toolId} toolId={toolId} shell={shell} /> : null;
}
