// Codex CLI's skills for Lectern's `/` and `$` lists. Codex names a skill in a prompt as `$name` (it has no slash
// command for one). `codex debug prompt-input` prints the input the model would see, sent nowhere (72 ms, no request,
// sandbox-tested with 0.177.3): its developer message <skills_instructions> lists the skill roots ("- `r0` = `<dir>`")
// and the skills ("- name: [description ](file: r0/name/SKILL.md)"), in the folder it runs in.
import { quoteShell as q } from '../backend/transport';
import type { CompletionItem } from '../shared/types';
import { t } from '../shared/i18n';

/** The target command: the home folder, the folder as Codex sees it, then the prompt input (stderr dropped). */
export function codexSkillsScript(command: string, cwd: string): string {
  const folder = cwd === '~' ? '"$HOME"' : cwd.startsWith('~/') ? `"$HOME"/${q(cwd.slice(2))}` : q(cwd);
  return `cd ${folder} || exit 1\nprintf '%s\\0%s\\0' "$HOME" "$(pwd -P)"\n${q(command)} debug prompt-input 2>/dev/null`;
}

const NAME = /^[A-Za-z0-9_][A-Za-z0-9_:-]{0,199}$/u;
/** The skills of `codex debug prompt-input`'s output (codexSkillsScript), each `kind: 'skill'` (inserted as `$name`):
 * Codex's own (`.system`) as built-in, a plugin's as plugin, those of the folder or a folder above it (its repository's
 * `.codex/skills`, `.agents/skills`) as the project's, the rest (CODEX_HOME, ~/.agents, /etc/codex) as the user's. */
export function codexSkillItems(output: string): CompletionItem[] {
  const [home = '', cwd = '', body = ''] = output.split('\0');
  let messages: unknown;
  try { messages = JSON.parse(body.trim()); } catch { throw new Error(t('codexCommands.skillsUnreadable')); }
  if (!Array.isArray(messages)) throw new Error(t('codexCommands.skillsUnreadable'));
  const texts = messages.flatMap(message => Array.isArray((message as { content?: unknown })?.content) ? (message as { content: unknown[] }).content : [])
    .map(part => (part as { text?: unknown })?.text).filter((text): text is string => typeof text === 'string');
  const block = texts.find(text => text.includes('<skills_instructions>'));
  if (!block) return [];
  const roots = new Map<string, string>();
  for (const [, alias, dir] of block.matchAll(/^- `([^`\n]+)` = `([^`\n]+)`$/gmu)) roots.set(alias, dir);
  const listed = block.slice(block.indexOf('### Available skills')).split('\n').slice(1);
  const seen = new Set<string>(), items: CompletionItem[] = [];
  for (const line of listed) {
    const match = /^- (\S+?): .*\((?:file|executor package|cloud package): ([^)\n]*)\)\s*$/u.exec(line) ?? /^- (\S+?):\s*$/u.exec(line);
    if (!match || !NAME.test(match[1]) || seen.has(match[1])) continue;
    seen.add(match[1]);
    const where = expand(match[2] ?? '', roots);
    items.push({ value: match[1], kind: 'skill', source: sourceOf(where, home, cwd, match[1]) });
  }
  return items;
}
const expand = (path: string, roots: Map<string, string>) => { const slash = path.indexOf('/'); const root = slash > 0 ? roots.get(path.slice(0, slash)) : undefined; return root ? root + path.slice(slash) : path; };
function sourceOf(path: string, home: string, cwd: string, name: string): CompletionItem['source'] {
  if (/\/\.system\//u.test(path)) return 'builtin';
  if (name.includes(':') || /\/\.codex\/plugins\//u.test(path)) return 'plugin';
  // The folder holding `.codex/skills` or `.agents/skills`: the working folder or one above it (not the home folder).
  const owner = /^(.*)\/\.(?:codex|agents)\/skills\//u.exec(path)?.[1];
  if (owner && owner !== home.replace(/\/+$/u, '') && (cwd === owner || cwd.startsWith(owner + '/'))) return 'project';
  return 'user';
}
