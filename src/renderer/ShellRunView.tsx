import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ansiPlain, ansiRuns, type AnsiRun } from '../shared/ansi-runs';
import { t } from '../shared/i18n';
import { useAgentWords } from './agents';
import type { ShellRun } from '../shared/types';
import type { OpenPath } from './artifact-paths';
import { ShellCode } from './ShellCode';
import './shell-run.css';

/** What Claude Code writes for a command that printed nothing. */
const NO_OUTPUT = '(Bash completed with no output)';

/** A `!` command as the prompt of its turn: the bash-mode mark, then the command, coloured as a shell command. */
export function ShellPrompt({ command, onOpen }: { command: string; onOpen: OpenPath }) {
  // The CLI of the conversation runs it (Claude Code's bash mode, Codex CLI's shell mode).
  return <div className="user-text shell-prompt" title={t('chat.shellCommandLabel', useAgentWords())}>
    <span className="shell-prompt-mark" aria-hidden="true">!</span>
    <ShellCode className="shell-prompt-code" text={command} onOpen={onOpen} />
  </div>;
}

/** The text a `!` command printed, for copying: its output, then its error output. */
export function shellOutputText(shell: ShellRun): string {
  if (shell.stdout === undefined) return '';
  return [shell.stdout === NO_OUTPUT ? '' : ansiPlain(shell.stdout), ansiPlain(shell.stderr ?? '')].map(text => text.replace(/\n+$/u, ''))
    .filter(text => text.trim()).join('\n');
}

const runClass = (run: AnsiRun) => [run.bold && 'ansi-b', run.dim && 'ansi-dim', run.italic && 'ansi-i', run.underline && 'ansi-u',
  run.tone && `tone-${run.tone}`].filter(Boolean).join(' ') || undefined;

/** Lines shown before a long output folds (it scrolls within that height until opened). */
const FOLDED_LINES = 16;

function Stream({ raw, kind }: { raw: string; kind: 'stdout' | 'stderr' }) {
  const runs = useMemo(() => ansiRuns(raw.replace(/\n+$/u, '')), [raw]);
  const lines = useMemo(() => runs.reduce((count, run) => count + (run.text.match(/\n/g)?.length ?? 0), 1), [runs]);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLPreElement>(null);
  // A new output (the reply read again) starts folded and scrolled to its end, like a terminal.
  useLayoutEffect(() => { if (box.current && !open) box.current.scrollTop = box.current.scrollHeight; }, [runs, open]);
  if (!runs.length) return null;
  const long = lines > FOLDED_LINES;
  return <div className="shell-stream" data-stream={kind}>
    {kind === 'stderr' && <div className="shell-stream-label">{t('chat.shellStderr')}</div>}
    <pre ref={box} className="shell-output-text" data-folded={long && !open || undefined} tabIndex={long && !open ? 0 : undefined}>
      {runs.map((run, i) => <span key={i} className={runClass(run)}>{run.text}</span>)}
    </pre>
    {long && <button type="button" className="shell-output-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
      {t(open ? 'chat.shellCollapse' : 'chat.shellExpand', { count: lines })}</button>}
  </div>;
}

/** What a `!` command printed, as the result of its turn: its output and error output apart, colours kept;
 * while it runs, that it runs. A stopped one Claude Code did not keep shows nothing (the reply says interrupted). */
export function ShellOutput({ shell, running }: { shell: ShellRun; running: boolean }) {
  if (shell.stdout === undefined) return running
    ? <div className="shell-output" data-shell-state="running" role="status"><span className="pulse-dot" />{t('chat.shellRunning')}</div> : null;
  const none = shell.stdout === NO_OUTPUT && !(shell.stderr ?? '').trim();
  return <div className="shell-output" data-shell-state="done">
    {none ? <p className="shell-output-none">{t('chat.shellNoOutput')}</p> : shell.stdout !== NO_OUTPUT && <Stream raw={shell.stdout} kind="stdout" />}
    {!!(shell.stderr ?? '').trim() && <Stream raw={shell.stderr!} kind="stderr" />}
  </div>;
}
