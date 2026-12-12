// Renaming a Codex CLI thread (research/features.md §3: /rename writes state_5.sqlite's threads.name and appends
// {"id","thread_name","updated_at"} to session_index.jsonl; nothing goes into the rollout). A running pane takes
// `/rename <title>` at once, even mid-turn; a saved thread is renamed by renameSavedThread (below), without a session.
import type { Transport } from '../backend/transport';
import { quoteShell as q } from '../backend/transport';
import type { Workspace } from '../shared/types';
import { t } from '../shared/i18n';
import { agySqliteScript } from '../agy/discovery';
import { CODEX_HOME, CODEX_STATE_DB, UUID } from './discovery';

/** The thread's name: the database's row ("db <json rows>" or "db none" when it cannot be read), then the index's
 * last entry for it ("index <json line>" or "index -"). */
export function codexTitleScript(thread: string): string {
  if (!UUID.test(thread)) throw new Error('Invalid Codex CLI thread id');
  const id = thread.toLowerCase();
  return `if [ -f ${CODEX_STATE_DB} ]; then printf 'db '; ${agySqliteScript(CODEX_STATE_DB, q(`select name from threads where id = '${id}'`))}; else printf 'db none'; fi
printf '\\n'
i=${CODEX_HOME}/session_index.jsonl
l=$([ -f "$i" ] && tail -c 4194304 "$i" | grep -F ${q(`"id":"${id}"`)} | tail -n 1)
if [ -n "$l" ]; then printf 'index %s\\n' "$l"; else printf 'index -\\n'; fi`;
}

/** codexTitleScript's reply: the database's name (null: the row has none; undefined: no row or no database to read)
 * and the index's (undefined: no entry). */
export function parseCodexTitle(text: string): { db?: string | null; index?: string } {
  const lines = text.split('\n'), db = lines.find(line => line.startsWith('db '))?.slice(3).trim();
  const index = lines.find(line => line.startsWith('index '))?.slice(6).trim();
  const out: { db?: string | null; index?: string } = {};
  try {
    const rows = db && db !== 'none' ? JSON.parse(db) as { name?: unknown }[] : undefined;
    if (Array.isArray(rows) && rows.length) out.db = typeof rows[0]?.name === 'string' ? rows[0].name : null;
  } catch { /* unreadable: the index decides */ }
  try {
    const entry = index && index !== '-' ? JSON.parse(index) as { thread_name?: unknown } : undefined;
    if (typeof entry?.thread_name === 'string') out.index = entry.thread_name;
  } catch { /* a cut line */ }
  return out;
}
/** Whether the thread is named `title` now: the database says so (it decides for a paginated thread), or, without a
 * readable row, the index. */
export function namedAs(found: { db?: string | null; index?: string }, title: string): boolean {
  const same = (value: string | null | undefined) => typeof value === 'string' && value.replace(/\s+/gu, ' ').trim() === title;
  return found.db !== undefined ? same(found.db) : same(found.index);
}

/** The JSON-RPC a saved thread's rename is (Codex's app-server, `codex app-server` on stdio: initialize, initialized,
 * thread/name/set). The thread is not loaded for it: no session starts, its rollout is left as it is, no request goes
 * to a model (sandbox-probed, 0.177.3: the database's name and session_index.jsonl change, the server ends at EOF). */
export function renameRequests(thread: string, title: string): string[] {
  return [JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'lectern', title: 'Lectern', version: '1' } } }),
    JSON.stringify({ method: 'initialized' }), JSON.stringify({ id: 2, method: 'thread/name/set', params: { threadId: thread.toLowerCase(), name: title } })];
}
/** The target command: the requests into `codex app-server` (its remote control kept off), held open until its answer to
 * the rename (at most 10 s), then closed (the server exits at the end of its input); prints that answer's line. */
export function renameScript(command: string, thread: string, title: string): string {
  const requests = renameRequests(thread, title).map(line => q(line)).join(' ');
  return `cd "$HOME" 2>/dev/null || cd /
d=$(mktemp -d "\${TMPDIR:-/tmp}/lectern-codex-rename.XXXXXX") || exit 1
trap 'rm -rf "$d"' EXIT
: > "$d/out"
{ printf '%s\\n' ${requests}
  n=0
  while [ "$n" -lt 100 ] && ! grep -Eq '"id":2[,}]' "$d/out"; do sleep 0.1; n=$((n + 1)); done
} | CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED=1 ${q(command)} app-server > "$d/out" 2>/dev/null
grep -E '"id":2[,}]' "$d/out" | head -n 1`;
}
/** Rename a saved thread with Codex's app-server (renameScript); its refusal said as Codex says it. */
export async function renameSavedThread(transport: Transport, workspace: Workspace, options: { command: string; thread: string; title: string }): Promise<void> {
  if (!UUID.test(options.thread)) throw new Error('Invalid Codex CLI thread id');
  const { stdout } = await transport.run(workspace, renameScript(options.command, options.thread, options.title), { tag: 'codex.rename.saved', timeoutMs: 30_000 });
  let answer: { result?: unknown; error?: { message?: unknown } } | undefined;
  try { answer = JSON.parse(stdout.toString('utf8').trim()); } catch { answer = undefined; }
  if (answer?.error) throw new Error(t('codexCommands.renameRefused', { reason: String(answer.error.message ?? '') }));
  if (!answer || !('result' in answer)) throw new Error(t('codexCommands.renameNoAnswer'));
}
