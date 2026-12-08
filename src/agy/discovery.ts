import { quoteShell as q } from '../backend/transport';

/** agy's own directory on the target: conversations, transcripts and the summaries index. */
export const AGY_DIR = '"$HOME/.gemini/antigravity-cli"';
/** tmux sessions Lectern starts for agy; the Claude Code side never lists them. */
export const AGY_SESSION_PREFIX = 'lectern-agy-';
const SEP = '|~lectern~|';
/** Pane options: the session id Lectern shows (a new chat's own id until agy names the conversation),
 * the conversation agy reports, and the folder it was started in. */
export const PANE_SESSION = '@lectern_agy_session';
export const PANE_CONVERSATION = '@lectern_agy_conversation';
export const PANE_CWD = '@lectern_agy_cwd';
const PANE_FORMAT = ['#{pane_id}', '#{pane_pid}', '#{pane_current_path}', '#{session_name}', '#{pane_current_command}', '#{pane_dead}',
  `#{${PANE_SESSION}}`, `#{${PANE_CONVERSATION}}`, `#{${PANE_CWD}}`, '#{pane_width}', '#{pane_height}', '#{cursor_x}', '#{cursor_y}', '#{cursor_flag}'].join(SEP);

export interface AgyPane {
  id: string; pid: number; cwd: string; sessionName: string; command: string; dead: boolean;
  /** The id Lectern lists the pane's conversation under. */
  sessionId?: string;
  conversationId?: string;
  boundCwd?: string;
  width: number; height: number; cursorX: number; cursorY: number; cursorVisible: boolean;
}

export function agyPaneProbe(tmux: (...args: string[]) => string): string {
  return `{ ${tmux('list-panes', '-a', '-F', PANE_FORMAT)} 2>/dev/null || true; } | awk -F '[|]~lectern~[|]' '$4 ~ /^${AGY_SESSION_PREFIX}/'`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function parseAgyPanes(text: string): AgyPane[] {
  return text.split('\n').flatMap(line => {
    const parts = line.split(SEP);
    if (parts.length < 14 || !/^%\d+$/.test(parts[0])) return [];
    const [id, pid, cwd, sessionName, command, dead, session, conversation, boundCwd, width, height, cursorX, cursorY, cursorFlag] = parts;
    return [{ id, pid: +pid, cwd, sessionName, command, dead: dead === '1',
      ...(UUID.test(session) && { sessionId: session.toLowerCase() }), ...(UUID.test(conversation) && { conversationId: conversation.toLowerCase() }),
      ...(boundCwd && { boundCwd }), width: +width, height: +height, cursorX: +cursorX, cursorY: +cursorY, cursorVisible: cursorFlag === '1' }];
  });
}
/** agy runs as the pane's own process (the launch shell execs it). */
export const agyAlive = (pane: AgyPane) => !pane.dead && /(^|\/)agy$/.test(pane.command);

export interface AgyConversation {
  id: string;
  title: string;
  preview: string;
  steps: number;
  updatedAt?: string;
  /** Folders the conversation works in (agy's workspace URIs as paths). */
  folders: string[];
  status: string;
}
const COLUMNS = 'conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status';
const QUERY = `select ${COLUMNS} from conversation_summaries where nesting_depth = 0 and coalesce(parent_conversation_id, '') = '' order by last_modified_time desc limit 2000`;
/** The summaries index as JSON rows. sqlite3 (macOS always has it; -json from 3.33) first, then Python;
 * neither: "none", and only conversations Lectern started or sees running are listed. */
export function agyConversationsScript(): string {
  const python = `import json, sqlite3, sys
c = sqlite3.connect('file:' + sys.argv[1] + '?mode=ro', uri=True)
cur = c.execute(sys.argv[2])
names = [d[0] for d in cur.description]
print(json.dumps([dict(zip(names, row)) for row in cur]))`;
  return `db=${AGY_DIR}/conversation_summaries.db
if [ ! -f "$db" ]; then printf '[]'
elif command -v sqlite3 >/dev/null 2>&1 && sqlite3 -json "$db" ${q(QUERY)} 2>/dev/null; then :
elif command -v python3 >/dev/null 2>&1 && [ "$(uname -s)" != Darwin ] && python3 -c ${q(python)} "$db" ${q(QUERY)} 2>/dev/null; then :
else printf 'none'; fi`;
}

function folderOf(uri: unknown): string | undefined {
  if (typeof uri !== 'string' || !uri.startsWith('file://')) return;
  try { return decodeURIComponent(uri.slice(7)).replace(/\/+$/, '') || '/'; } catch { return; }
}
export function parseAgyConversations(text: string): AgyConversation[] | undefined {
  const trimmed = text.trim();
  if (trimmed === 'none') return undefined;
  let rows: unknown;
  try { rows = JSON.parse(trimmed || '[]'); } catch { return undefined; }
  if (!Array.isArray(rows)) return undefined;
  return rows.flatMap(row => {
    const item = row && typeof row === 'object' ? row as Record<string, unknown> : {};
    if (typeof item.conversation_id !== 'string' || !UUID.test(item.conversation_id)) return [];
    let uris: unknown = [];
    try { uris = JSON.parse(String(item.workspace_uris ?? '[]')); } catch { /* no folders */ }
    const time = typeof item.last_modified_time === 'string' ? Date.parse(item.last_modified_time.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1').replace(/\+00:00$/, 'Z')) : NaN;
    return [{ id: item.conversation_id.toLowerCase(), title: String(item.title ?? '').trim(), preview: String(item.preview ?? '').trim(),
      steps: Number(item.step_count) || 0, ...(Number.isFinite(time) && { updatedAt: new Date(time).toISOString() }),
      folders: Array.isArray(uris) ? uris.flatMap(uri => folderOf(uri) ?? []) : [], status: String(item.status ?? '') }];
  });
}

/** The transcript of a conversation, as a shell word ("$HOME/…"). */
export function agyTranscriptPath(conversationId: string): string {
  if (!UUID.test(conversationId)) throw new Error('Invalid agy conversation id');
  return `${AGY_DIR}/brain/${conversationId.toLowerCase()}/.system_generated/logs/transcript.jsonl`;
}
