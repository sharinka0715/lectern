/**
 * A file's kind for its icon's colour in the file tree and on its tab (UI v3, V04): scripts, data, documents and
 * stylesheets take the syntax colours the preview already uses (styles.css, --file-icon-*); anything else is plain.
 */
export type FileKind = 'script' | 'data' | 'doc' | 'style' | 'media' | 'other';

const kinds: Record<Exclude<FileKind, 'other'>, string[]> = {
  script: ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'py', 'pyi', 'go', 'rs', 'rb', 'java', 'kt', 'kts', 'swift', 'c', 'h', 'cc', 'cpp', 'cxx',
    'hpp', 'hh', 'cs', 'php', 'lua', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'pl', 'r', 'scala', 'dart', 'ex', 'exs', 'erl', 'hs', 'ml', 'clj', 'zig', 'vue', 'svelte'],
  data: ['json', 'jsonc', 'json5', 'jsonl', 'ndjson', 'yaml', 'yml', 'toml', 'xml', 'csv', 'tsv', 'ini', 'cfg', 'conf', 'env', 'lock', 'sql', 'graphql', 'proto'],
  doc: ['md', 'mdx', 'markdown', 'txt', 'rst', 'adoc', 'org', 'tex', 'log', 'pdf'],
  style: ['css', 'scss', 'sass', 'less', 'styl', 'html', 'htm'],
  media: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'avif', 'mp4', 'webm', 'mov', 'mp3', 'wav', 'ogg', 'flac', 'm4a'],
};
const byExtension = new Map(Object.entries(kinds).flatMap(([kind, extensions]) => extensions.map(extension => [extension, kind as FileKind])));
/** Names without an extension that are still one of the kinds. */
const byName = new Map<string, FileKind>([['dockerfile', 'script'], ['makefile', 'script'], ['license', 'doc'], ['readme', 'doc'], ['changelog', 'doc']]);

/** The kind of a file by its name (or path): its extension, case aside; unknown ones are 'other'. */
export function fileKind(name: string): FileKind {
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1).toLowerCase();
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return byName.get(base) ?? 'other';
  return byExtension.get(base.slice(dot + 1)) ?? 'other';
}
