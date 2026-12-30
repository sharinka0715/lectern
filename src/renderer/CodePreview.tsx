import { useLocale } from "./i18n";
import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { LineRange } from './artifact-paths';
import type { Segment } from './syntax-highlight';
import { t } from '../shared/i18n';

const INITIAL_VISIBLE_LINES = 2000;
const LINES_STEP = 2000;
const INITIAL_LINE_CHARS = 200_000;
const LINE_CHARS_STEP = 200_000;

const byExtension: Record<string, string> = {
  c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', cu: 'cpp', cuh: 'cpp', cs: 'csharp',
  css: 'css', less: 'less', scss: 'scss', go: 'go', java: 'java', kt: 'kotlin', scala: 'scala', gradle: 'gradle',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript', tsx: 'typescript',
  json: 'json', jsonl: 'json', ipynb: 'json', html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', vue: 'xml', svelte: 'xml',
  lua: 'lua', m: 'objectivec', php: 'php', pl: 'perl', ps1: 'powershell', py: 'python', rb: 'ruby', rs: 'rust',
  sh: 'bash', bash: 'bash', zsh: 'bash', sql: 'sql', swift: 'swift', toml: 'ini', ini: 'ini', conf: 'ini',
  yaml: 'yaml', yml: 'yaml', diff: 'diff', patch: 'diff', proto: 'protobuf', r: 'r', tex: 'latex',
  graphql: 'graphql', cmake: 'cmake', dart: 'dart', ex: 'elixir', exs: 'elixir', hs: 'haskell', jl: 'julia', nim: 'nim',
  md: 'markdown', markdown: 'markdown', mdown: 'markdown',
};
const byName: Record<string, string> = { dockerfile: 'dockerfile', makefile: 'makefile', 'cmakelists.txt': 'cmake' };

export function codeLanguage(name: string): string | undefined {
  const lower = name.toLowerCase();
  if (byName[lower]) return byName[lower];
  const dot = lower.lastIndexOf('.');
  return dot > 0 || (dot === 0 && lower.length > 1) ? byExtension[lower.slice(dot + 1)] : undefined;
}

let loader: Promise<typeof import('./syntax-highlight')> | undefined;
const highlighter = () => loader ??= import('./syntax-highlight');

/**
 * Source text with optional highlighting, line numbers and wrapping. The plain lines show at once;
 * highlighted lines replace them when the grammar has loaded. Line numbers are generated
 * content, so selecting and copying returns the file's own text. `focus` (a citation such as
 * a.ts:12-20) marks those lines and scrolls the first of them to the middle of the view.
 */
export const CodePreview = memo(function CodePreview({ text, name, highlight, lineNumbers, wrap, focus, className = '' }: {
  text: string; name: string; highlight: boolean; lineNumbers: boolean; wrap: boolean; focus?: LineRange; className?: string;
}) {
  useLocale();
  const pre = useRef<HTMLPreElement>(null);
  const language = highlight ? codeLanguage(name) : undefined;
  const [highlighted, setHighlighted] = useState<{ text: string; language: string; lines: Segment[][] }>();
  const minVisible = focus ? Math.max(INITIAL_VISIBLE_LINES, focus.end + 200) : INITIAL_VISIBLE_LINES;
  const [visibleLines, setVisibleLines] = useState(minVisible);
  const [lineCharLimit, setLineCharLimit] = useState(INITIAL_LINE_CHARS);
  useEffect(() => {
    setVisibleLines(minVisible);
    setLineCharLimit(INITIAL_LINE_CHARS);
  }, [text, minVisible]);
  useEffect(() => {
    const line = focus && pre.current?.querySelector('code')?.children[Math.max(0, focus.start - 1)];
    line?.scrollIntoView({ block: 'center', inline: 'nearest' });
  }, [focus, text, visibleLines]);
  useEffect(() => {
    if (!language) return;
    let live = true;
    highlighter().then(module => {
      const lines = module.highlightLines(text, language);
      if (live) setHighlighted({ text, language, lines });
    }).catch(() => { /* Keep the plain text when a grammar cannot load or parse. */ });
    return () => { live = false; };
  }, [text, language]);
  const plainLines = useMemo(() => {
    const parts = text.split('\n');
    return parts.length > 1 && parts.at(-1) === '' ? parts.slice(0, -1) : parts;
  }, [text]);
  const current = highlighted && highlighted.text === text && highlighted.language === language ? highlighted.lines : undefined;
  const lines: (Segment[] | string)[] = useMemo(() => {
    if (!current) return plainLines;
    const last = current.at(-1);
    return current.length > 1 && !last?.length ? current.slice(0, -1) : current;
  }, [current, plainLines]);
  const shownCount = Math.min(lines.length, visibleLines);
  const displayed = shownCount < lines.length ? lines.slice(0, shownCount) : lines;
  const hasClippedLine = !current && displayed.some(line => typeof line === 'string' && line.length > lineCharLimit);
  const hasMoreLines = shownCount < lines.length;
  const focused = (index: number) => !!focus && index + 1 >= focus.start && index + 1 <= focus.end || undefined;
  const block = <pre ref={pre} className={`code-preview ${className}`.trim()} data-wrap={wrap} data-line-numbers={lineNumbers}
    data-language={language} data-highlighted={!!current || undefined}
    style={{ '--line-digits': String(Math.max(2, String(lines.length).length)) } as CSSProperties}>
    <code>{displayed.map((line, index) => <span className="code-line" key={index} data-focus={focused(index)}><span className="code-text">
      {typeof line === 'string'
        ? (line.length > lineCharLimit ? `${line.slice(0, lineCharLimit)}…` : line)
        : line.map((segment, at) => segment.className
          ? <span key={at} className={segment.className}>{segment.text}</span> : segment.text)}
      {'\n'}
    </span></span>)}</code>
  </pre>;
  if (!hasMoreLines && !hasClippedLine) return block;
  return <>
    {block}
    <div className="code-preview-more" role="status">
      {hasMoreLines && <>
        <button type="button" className="secondary-button" onClick={() => setVisibleLines(n => Math.min(lines.length, n + LINES_STEP))}>
          {t('files.codeLoadMoreLines', { count: Math.min(LINES_STEP, lines.length - shownCount) })}
        </button>
        <span>{t('files.codeLinesShown', { shown: shownCount, total: lines.length })}</span>
      </>}
      {hasClippedLine && <>
        <button type="button" className="secondary-button" onClick={() => setLineCharLimit(n => n + LINE_CHARS_STEP)}>
          {t('files.codeLoadMoreChars', { kb: Math.round(LINE_CHARS_STEP / 1000) })}
        </button>
        <span>{t('files.codeLongLineShown', { kb: Math.round(lineCharLimit / 1000) })}</span>
      </>}
    </div>
  </>;
});
