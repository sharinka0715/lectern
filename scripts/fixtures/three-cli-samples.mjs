// Saved conversations of Claude Code, Antigravity CLI and Codex CLI in the same folders, written straight into an
// isolated HOME for the merged sidebar's desktop test and screenshots (scripts/merged-sidebar-e2e.mjs): no CLI runs,
// nothing reads the user's own. Claude Code's are JSONL files under CLAUDE_CONFIG_DIR/projects with an ai-title;
// Antigravity's are rows of its summaries index (conversation_summaries.db, written with node:sqlite, else python3)
// over a copy of tests/fixtures/agy/basic.transcript.jsonl; Codex's are rollouts (scripts/codex-matrix/big-history.mjs)
// named in session_index.jsonl, their times the files' mtimes (no state database: Lectern lists them from the files).
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { writeBigHistory } from '../codex-matrix/big-history.mjs';
import { installMockClaude } from './mock-claude-bin.mjs';

const AGY_SAMPLE = new URL('../../tests/fixtures/agy/basic.transcript.jsonl', import.meta.url);
const lines = rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n';

const hostTools = readFileSync(new URL('../../src/shared/host-tools.ts', import.meta.url), 'utf8');
/** The CLI version Lectern tests (src/shared/host-tools.ts TESTED_AGY, TESTED_CODEX). */
const tested = name => new RegExp(`${name} = '([\\d.]+)'`).exec(hostTools)?.[1];
/**
 * The three CLIs on the test's PATH (`bin`, put first): the mock Claude Code (mock-claude-bin.mjs), and Antigravity and
 * Codex CLI as stand-ins that only tell the versions Lectern tests (no "missing" or "other version" notice). A real
 * agy or codex run with the sample HOME would take over its state: agy rewrites its summaries index from its own
 * conversations, dropping the sample's rows. They fail anything else, so nothing starts.
 */
export async function installCliStubs(bin) {
  await installMockClaude(bin);
  const stub = (version, name) => `#!/bin/sh\ncase "$1" in (--version) echo "${version}"; exit 0;; esac\necho '${name}: a stand-in of the merged sidebar test' >&2\nexit 1\n`;
  writeFileSync(path.join(bin, 'agy'), stub(tested('TESTED_AGY') ?? '1.5.30', 'agy'), { mode: 0o755 });
  writeFileSync(path.join(bin, 'codex'), stub(`codex-cli ${tested('TESTED_CODEX') ?? '0.177.4'}`, 'codex'), { mode: 0o755 });
}

/** The environment the app reads them through: HOME (Antigravity's and Codex's homes in it), CLAUDE_CONFIG_DIR, CODEX_HOME. */
export function sampleHomes(root) {
  const home = path.join(root, 'home');
  return { home, claudeDir: path.join(root, 'claude'), codexHome: path.join(home, '.codex'), agyDir: path.join(home, '.gemini', 'antigravity-cli') };
}

/**
 * `chats`: `{ cli: 'claude' | 'agy' | 'codex', cwd, title, minutesAgo }` each. Returns them with their ids: `id` as
 * the sidebar keys the row (data-session-id), and the time written (`updatedAt`).
 */
export function writeThreeCliSamples(root, chats, now = Date.now()) {
  const { home, claudeDir, codexHome, agyDir } = sampleHomes(root);
  for (const dir of [home, claudeDir, codexHome, agyDir]) mkdirSync(dir, { recursive: true });
  const agyRows = [];
  const written = chats.map(chat => {
    const time = now - chat.minutesAgo * 60_000, updatedAt = new Date(time).toISOString();
    mkdirSync(chat.cwd, { recursive: true });
    if (chat.cli === 'claude') return { ...chat, id: writeClaude(claudeDir, chat, time), updatedAt };
    if (chat.cli === 'codex') return { ...chat, id: writeCodex(codexHome, chat, time), updatedAt };
    const id = randomUUID();
    const logs = path.join(agyDir, 'brain', id, '.system_generated', 'logs');
    mkdirSync(logs, { recursive: true });
    copyFileSync(AGY_SAMPLE, path.join(logs, 'transcript.jsonl'));
    utimesSync(path.join(logs, 'transcript.jsonl'), time / 1000, time / 1000);
    agyRows.push({ id, title: chat.title, cwd: chat.cwd, modified: updatedAt.replace('T', ' ').replace('Z', '000000+00:00') });
    return { ...chat, id, updatedAt };
  });
  if (agyRows.length) writeAgyIndex(path.join(agyDir, 'conversation_summaries.db'), agyRows);
  return written;
}

function writeClaude(claudeDir, { cwd, title }, time) {
  const project = path.join(claudeDir, 'projects', cwd.replace(/[^a-z0-9-]/gi, '-'));
  mkdirSync(project, { recursive: true });
  const sessionId = randomUUID(), timestamp = new Date(time).toISOString(), file = path.join(project, `${sessionId}.jsonl`);
  writeFileSync(file, lines([
    { type: 'user', uuid: randomUUID(), sessionId, cwd, timestamp, message: { role: 'user', content: title } },
    { type: 'assistant', uuid: randomUUID(), sessionId, cwd, timestamp, message: { id: randomUUID(), role: 'assistant',
      content: [{ type: 'text', text: `Claude Code: ${title}` }], stop_reason: 'end_turn' } },
    { type: 'ai-title', sessionId, aiTitle: title },
  ]));
  utimesSync(file, time / 1000, time / 1000);
  return sessionId;
}

function writeCodex(codexHome, { cwd, title }, time) {
  const thread = randomUUID();
  const { files } = writeBigHistory({ codexHome, thread, cwd, turns: 1, start: time - 60_000, prompt: () => title, reply: () => `Codex: ${title}` });
  for (const file of files) utimesSync(file, time / 1000, time / 1000);
  appendFileSync(path.join(codexHome, 'session_index.jsonl'), JSON.stringify({ id: thread, thread_name: title, updated_at: new Date(time).toISOString() }) + '\n');
  return thread;
}

/** agy's summaries index: the columns Lectern reads (src/agy/discovery.ts), top-level conversations. */
function writeAgyIndex(db, rows) {
  const schema = `create table if not exists conversation_summaries (conversation_id text primary key, title text, preview text,
    step_count integer, last_modified_time text, workspace_uris text, status text, nesting_depth integer, parent_conversation_id text)`;
  const values = rows.map(row => [row.id, row.title, row.title, 4, row.modified, JSON.stringify([`file://${row.cwd}`]), 'CASCADE_RUN_STATUS_IDLE', 0, null]);
  const insert = 'insert or replace into conversation_summaries values (?, ?, ?, ?, ?, ?, ?, ?, ?)';
  try {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const database = new DatabaseSync(db);
    database.exec(schema);
    const statement = database.prepare(insert);
    for (const row of values) statement.run(...row);
    database.close();
  } catch (error) {
    if (!/sqlite|getBuiltinModule|not a function/i.test(String(error?.message ?? error))) throw error;
    execFileSync('python3', ['-c', `import json, sqlite3, sys
c = sqlite3.connect(sys.argv[1]); c.execute(sys.argv[2])
for row in json.loads(sys.argv[4]): c.execute(sys.argv[3], row)
c.commit()`, db, schema, insert, JSON.stringify(values)]);
  }
}
