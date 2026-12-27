import { Fragment, memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocale } from './i18n';
import Markdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import type { PluggableList } from 'unified';
import { isKatex, katexOptions } from './markdown-math';
import { replySyntax } from './markdown-syntax';
import { replyHtml } from './markdown-html';
import type { Element, ElementContent, Root } from 'hast';
import { Check, Copy, Image as ImageIcon } from 'lucide-react';
import { reportActionError } from './diagnostics';
import { adjacentFileNames, artifactPath, citedLines, findPathReferences, pathBasename, type LineRange, type OpenPath, type PathReference } from './artifact-paths';

import { useArtifactResolution } from './ArtifactReferenceScope';
import { WorkspaceImage, type ImageSize } from './ChatImage';
import { FlowchartBlock } from './FlowchartBlock';
import { isFlowchartLanguage, parseFlowchart } from './flowchart-parse';
import { t } from '../shared/i18n';

export function FileLink({ path, lines, onOpen, children, prose = false, inline = false }: { path: string; lines?: LineRange; onOpen: OpenPath; children: ReactNode; explicit?: boolean; prose?: boolean; inline?: boolean }) {
  const { ref, match, pending } = useArtifactResolution(path);
  const spacePressed = useRef(false);
  // A path shows as a link at once, as written, while the machine is asked whether it is there (the
  // checks go in batches and may wait seconds behind a long transcript's); one not there goes back to text.
  // 'outside' is an explicit path in a macOS privacy folder: not checked in the background, opened on request.
  if (match === 'missing' && prose && typeof children === 'string') {
    return split<ReactNode>(children, adjacentFileNames(children), value => value, (r, value) =>
      <FileLink key={r.start} path={r.path} onOpen={onOpen} inline={inline}>{value}</FileLink>);
  }
  const target = match === 'outside' || pending ? ref : match && typeof match === 'object' ? match.path : undefined;
  if (!target) return <>{children}</>;
  const cited = lines && (lines.end > lines.start ? `${lines.start}-${lines.end}` : String(lines.start));
  const props = { className: 'artifact-link', title: t('files.open', { name: cited ? `${target}:${cited}` : target }), 'data-file-path': target,
    'data-file-lines': cited, 'data-file-pending': pending || undefined, onClick: () => onOpen(target, lines) };
  // Chromium lays out native buttons as atomic boxes even with display: inline.
  // A non-atomic inline lets code around or inside the link paint on every line.
  if (inline) return <span {...props} role="button" tabIndex={0}
    onKeyDown={event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        event.currentTarget.click();
      } else if (event.key === ' ') {
        event.preventDefault();
        if (!event.repeat) spacePressed.current = true;
      }
    }}
    onKeyUp={event => {
      if (event.key !== ' ' || !spacePressed.current) return;
      event.preventDefault();
      spacePressed.current = false;
      event.currentTarget.click();
    }}
    onBlur={() => { spacePressed.current = false; }}>{children}</span>;
  return <button type="button" {...props}>{children}</button>;
}

function split<T>(text: string, refs: PathReference[], plain: (value: string) => T, link: (ref: PathReference, value: string) => T): T[] {
  let end = 0;
  const nodes: T[] = [];
  for (const ref of refs) {
    if (end < ref.start) nodes.push(plain(text.slice(end, ref.start)));
    nodes.push(link(ref, text.slice(ref.start, ref.end)));
    end = ref.end;
  }
  if (end < text.length) nodes.push(plain(text.slice(end)));
  return nodes;
}

/** Extract the fenced language (`language-xxx`) from a HAST `<code>` node. */
function codeFenceLanguage(node: Element): string | undefined {
  const classes = node.properties.className;
  if (!Array.isArray(classes)) return undefined;
  for (const item of classes) {
    const match = /^language-([A-Za-z0-9_-]+)$/.exec(String(item));
    if (match) return match[1];
  }
  return undefined;
}

function hastText(node: ElementContent): string {
  if (node.type === 'text') return node.value;
  if (node.type === 'element') return node.children.map(hastText).join('');
  return '';
}

/** Work on the parsed tree so code blocks, existing links and Markdown punctuation stay intact. */
function linkFileText() {
  return (root: Root) => {
    function walk(parent: Root | Element) {
      // A formula's text is TeX output, not prose that names files.
      if (parent.type === 'element' && isKatex(parent)) return;
      if (parent.type === 'element' && parent.tagName === 'code' && isFlowchartLanguage(codeFenceLanguage(parent))) return;
      if (parent.type === 'element' && parent.tagName === 'a') {
        for (const child of parent.children) {
          if (child.type === 'element' && child.tagName === 'img') child.properties.dataLinkImage = true;
        }
        return;
      }
      parent.children = parent.children.flatMap((child): typeof parent.children => {
        if (child.type === 'element') walk(child);
        if (child.type !== 'text') return [child];
        return split<ElementContent>(child.value, findPathReferences(child.value, parent.type === 'element' && parent.tagName === 'code'),
          value => ({ type: 'text', value }),
          (ref, value) => ({ type: 'element', tagName: 'a', properties: { dataArtifactPath: ref.path, dataLineStart: ref.lines?.start, dataLineEnd: ref.lines?.end },
            children: [{ type: 'text', value }] }));
      }) as typeof parent.children;
    }
    walk(root);
  };
}

/** A fenced block keeps its own text for copying; file links inside it copy as their visible text. */
function CodeBlock({ children }: { children?: ReactNode }) {
  const pre = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(id);
  }, [copied]);
  async function copy() {
    const text = pre.current?.textContent?.replace(/\n$/, '') ?? '';
    try {
      await window.desktop.copyText(text);
      setCopied(true);
    } catch (error) { reportActionError(error, '复制代码失败'); }
  }
  return <div className="code-block">
    <pre ref={pre}>{children}</pre>
    <button type="button" className="code-copy" aria-label={t(copied ? 'files.copiedCode' : 'files.copyCode')} title={t(copied ? 'files.copied' : 'files.copyCode')}
      data-copied={copied || undefined} onClick={() => void copy()}>{copied ? <Check size={14} /> : <Copy size={14} />}</button>
  </div>;
}

/** The size an `<img>` was written with (markdown-html.ts keeps `width` and `height`). */
function imageSize(element: Element): ImageSize | undefined {
  const value = (key: string) => { const v = element.properties[key]; return typeof v === 'string' || typeof v === 'number' ? String(v) : undefined; };
  const width = value('width'), height = value('height');
  return width || height ? { width, height } : undefined;
}

// GFM and formulas (`$…$`, `$$…$$`), then the reply's own fix-ups (replySyntax); KaTeX sets formulas before files are linked.
const markdownPlugins: PluggableList = [remarkGfm, remarkMath, replySyntax];
const filePlugins: PluggableList = [[rehypeKatex, katexOptions], linkFileText];
// The same with the HTML tags some models write (Antigravity's: `<br>` in table cells) shown as elements.
const htmlPlugins: PluggableList = [...markdownPlugins, replyHtml];

export const ArtifactMarkdown = memo(function ArtifactMarkdown({ text, onOpen, inlineImages = false, html = false }: {
  text: string; onOpen: OpenPath; inlineImages?: boolean;
  /** Show the HTML tags of markdown-html.ts as elements, not as written. */
  html?: boolean;
}) {
  // Re-render on language switches while keeping component identities stable so inline images & open lightboxes never unmount.
  useLocale();
  const latest = useRef({ onOpen, inlineImages });
  latest.current = { onOpen, inlineImages };
  const stableOpen = useRef<OpenPath>((path, lines) => latest.current.onOpen(path, lines)).current;
  // 末尾正文持续写入或父组件轮询刷新时，始终沿用同一组件函数引用，避免图片和放大浮窗被卸载重建。
  const components = useMemo<Components>(() => ({
      pre: ({ node, children }) => {
        const codeChild = node?.children.find((child): child is Element => child.type === 'element' && child.tagName === 'code');
        const lang = codeChild ? codeFenceLanguage(codeChild) : undefined;
        if (codeChild && isFlowchartLanguage(lang)) {
          const source = hastText(codeChild);
          const parsed = parseFlowchart(source, lang);
          if (parsed) return <FlowchartBlock parsed={parsed} source={source}>{children}</FlowchartBlock>;
        }
        return <CodeBlock>{children}</CodeBlock>;
      },
      img: ({ src, alt, node }) => {
        if (node?.properties.dataLinkImage) return <span><ImageIcon size={13} /> {alt || t('files.image')}</span>;
        const path = typeof src === 'string' && artifactPath(src, true);
        if (path && latest.current.inlineImages) return <WorkspaceImage path={path} name={alt || pathBasename(path)} onOpen={stableOpen} size={node && imageSize(node)} />;
        return path ? <FileLink path={path} onOpen={stableOpen}><ImageIcon size={13} />{alt || pathBasename(path)}</FileLink>
          : <span className="image-placeholder">{t('files.imagePlaceholder', { alt: alt || t('files.imageAttachment') })}</span>;
      },
      a: ({ node, href, children }) => {
        const path = node?.properties.dataArtifactPath ?? (href && artifactPath(href, true));
        const start = node?.properties.dataLineStart, end = node?.properties.dataLineEnd;
        const lines = typeof start === 'number' && typeof end === 'number' ? { start, end } : !node?.properties.dataArtifactPath && href ? citedLines(href) : undefined;
        const link = typeof path === 'string' && path ? <FileLink path={path} lines={lines} onOpen={stableOpen} prose={!!node?.properties.dataArtifactPath} inline>{children}</FileLink>
          : href && /^https?:\/\//i.test(href) ? <a href={href} target="_blank" rel="noreferrer noopener">{children}</a> : <span>{children}</span>;
        if (!latest.current.inlineImages || !node) return link;
        // 图片本身可放大，包裹图片的 Markdown 链接仍使用自己的目的地址。
        const images = node.children.filter((child): child is Element => child.type === 'element' && child.tagName === 'img');
        if (!images.length) return link;
        const sources = images.map(child => typeof child.properties.src === 'string' && artifactPath(child.properties.src, true));
        // A picture linked to itself (a README's thumbnail that opens the original) is only the picture: it opens the same file.
        const self = typeof path === 'string' && sources.every(src => src === path)
          && node.children.every(child => child.type === 'element' && child.tagName === 'img' || child.type === 'text' && !child.value.trim());
        return <>{images.map((child, index) => {
          const src = sources[index];
          return src && <WorkspaceImage key={index} path={src} name={String(child.properties.alt || pathBasename(src))} onOpen={stableOpen} size={imageSize(child)} />;
        })}{!self && link}</>;
      },
    }), [stableOpen]);
  return <Markdown remarkPlugins={html ? htmlPlugins : markdownPlugins} rehypePlugins={filePlugins} components={components}
    urlTransform={url => artifactPath(url, true) ? url : defaultUrlTransform(url)}>{text}</Markdown>;
});

/** The user's prompt stays selectable verbatim, including angle brackets, commands and Markdown syntax.
 * `chips` replace the attachment mentions they cover (positions in `text`). */
export function LinkedUserText({ text, onOpen, chips = [] }: { text: string; onOpen: OpenPath; chips?: { start: number; end: number; node: ReactNode }[] }) {
  if (!chips.length) return linkedPrompt(text, onOpen);
  const nodes: ReactNode[] = [];
  let end = 0;
  for (const chip of chips) {
    if (chip.start < end) continue;
    if (end < chip.start) nodes.push(<Fragment key={`text:${end}`}>{linkedPrompt(text.slice(end, chip.start), onOpen)}</Fragment>);
    nodes.push(<Fragment key={`chip:${chip.start}`}>{chip.node}</Fragment>);
    end = chip.end;
  }
  if (end < text.length) nodes.push(<Fragment key={`text:${end}`}>{linkedPrompt(text.slice(end), onOpen)}</Fragment>);
  return nodes;
}

function linkedPrompt(text: string, onOpen: OpenPath) {
  const refs: PathReference[] = [];
  let end = 0;
  function plain(until: number) {
    for (const ref of findPathReferences(text.slice(end, until))) refs.push({ ...ref, start: end + ref.start, end: end + ref.end });
  }
  for (const match of text.matchAll(/!?\[[^\]\n]*\]\((?:<([^>\n]+)>|([^()\s]+))\)/g)) {
    plain(match.index);
    end = match.index + match[0].length;
    const path = artifactPath(match[1] ?? match[2], true), lines = citedLines(match[1] ?? match[2]);
    if (path) refs.push({ start: match.index, end, path, ...lines && { lines } });
  }
  plain(text.length);
  return split<ReactNode>(text, refs, value => value, (ref, value) => value.startsWith('![')
    ? <WorkspaceImage key={ref.start} path={ref.path} name={value.slice(2, value.indexOf(']')) || pathBasename(ref.path)} fallback={value} onOpen={onOpen} />
    : <FileLink key={ref.start} path={ref.path} lines={ref.lines} onOpen={onOpen} prose={value === ref.path}>{value}</FileLink>);
}

export function LinkedToolText({ text, onOpen, input = false }: { text: string; onOpen: OpenPath; input?: boolean }) {
  // Native tool arguments are pretty-printed JSON. Parse the string value once so escaped
  // backslashes, quotes, spaces and extensionless files refer to the original path.
  const fields = /"(?:file_path|filePath|path|dir_path|directory|cwd|notebook_path|filename|output_path)"\s*:\s*("(?:[^"\\]|\\.)*")/g;
  const refs: PathReference[] = [];
  let last = 0;
  function plain(until: number) {
    for (const ref of findPathReferences(text.slice(last, until))) refs.push({ ...ref, start: last + ref.start, end: last + ref.end });
  }
  if (input) for (const m of text.matchAll(fields)) {
    const start = m.index + m[0].length - m[1].length + 1;
    let path: string | undefined;
    try { path = artifactPath(JSON.parse(m[1])); } catch { continue; }
    if (!path) continue;
    plain(m.index);
    last = start + m[1].length - 2;
    refs.push({ start, end: last, path });
    last++;
  }
  plain(text.length);
  return <pre>{split<ReactNode>(text, refs, value => value, (ref, value) =>
    <Fragment key={ref.start}><FileLink path={ref.path} lines={ref.lines} onOpen={onOpen} prose={!input && value === ref.path}>{value}</FileLink></Fragment>)}</pre>;
}
