// End-to-end verification that relocated conversation directories/files linked via symlinks
// work across Codex CLI, Claude Code, Antigravity CLI, and Usage scanning (while broken symlinks
// and cyclic links are safely ignored).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Backend } from '../src/backend';
import { readActivityFiles, decodeActivityFiles } from '../src/backend/activity-files';
import { projectSlug } from '../src/backend/history';
import { readRecentCustomTitle } from '../src/backend/session-title';
import { quoteShell as q, Transport } from '../src/backend/transport';
import { listUsageFiles, readUsageFiles } from '../src/backend/usage-scan';
import { CodexBackend } from '../src/codex/backend';
import { codexWindowScript, codexOlderScript, codexGoalBeforeScript, decodeCodexWindow, decodeCodexOlder, parseCodexGoalBefore } from '../src/codex/read';
import { codexSubagentsScript, parseCodexSubagents } from '../src/codex/subagents';
import { sideMarkScript, sideAnswerScript, parseSideAnswer } from '../src/codex/side';
import { codexTurnIndexScript } from '../src/codex/turn-index';
import { agyReplyProgressScript, agyTranscriptPath, parseAgyReplyProgress } from '../src/agy/discovery';
import { decodeWindow, transcriptWindowScript } from '../src/agy/read';
import { agyTurnIndexScript } from '../src/agy/turn-index';
import { MessageDisplay } from '../src/core/message-display';
import type { Workspace } from '../src/shared/types';
import { fixtureClaudeConfig } from './helpers/claude-config';

const posix = { skip: process.platform === 'win32' ? 'POSIX only' : false };
const hasZstd = (() => { try { execFileSync('sh', ['-c', 'command -v zstd'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const hasPythonSqlite = (() => { try { execFileSync('python3', ['-c', 'import sqlite3'], { stdio: 'ignore' }); return true; } catch { return false; } })();

function codexRollout(threadId: string, cwd: string, turns: { user: string; assistant: string }[], extra: { parentThread?: string; threadSource?: string; forkedFrom?: string; rolloutId?: string; historyBase?: { rollout_id: string; byte_offset: number } } = {}) {
  const rows: unknown[] = [];
  let ord = 0;
  const at = (s: number) => `2026-12-20T10:00:${String(s).padStart(2, '0')}.000Z`;
  rows.push({
    timestamp: at(ord), ordinal: ord++, type: 'session_meta',
    payload: {
      id: threadId, timestamp: at(0), cwd, originator: 'codex_cli_rs', cli_version: '0.180.0',
      source: extra.parentThread ? { subagent: 'thread_spawn' } : 'cli',
      ...(extra.parentThread && { parent_thread_id: extra.parentThread, agent_path: '/root/worker' }),
      ...(extra.threadSource && { thread_source: extra.threadSource }),
      ...(extra.forkedFrom && { forked_from_id: extra.forkedFrom }),
      ...(extra.rolloutId && { rollout_id: extra.rolloutId }),
      ...(extra.historyBase && { history_base: extra.historyBase }),
    },
  });
  rows.push({ timestamp: at(ord), ordinal: ord++, type: 'turn_context', payload: { cwd, model: 'gpt-6.3-astra' } });
  for (let i = 0; i < turns.length; i++) {
    const turnId = `turn-${i + 1}`;
    rows.push({ timestamp: at(ord), ordinal: ord++, type: 'event_msg', payload: { type: 'task_started', turn_id: turnId } });
    rows.push({ timestamp: at(ord), ordinal: ord++, type: 'event_msg', payload: { type: 'item_completed', turn_id: turnId, item: { type: 'UserMessage', id: `u-${i}`, content: [{ type: 'Text', text: turns[i].user }] } } });
    rows.push({ timestamp: at(ord), ordinal: ord++, type: 'event_msg', payload: { type: 'item_completed', turn_id: turnId, item: { type: 'AgentMessage', id: `a-${i}`, phase: 'final_answer', content: [{ type: 'Text', text: turns[i].assistant }] } } });
    rows.push({ timestamp: at(ord), ordinal: ord++, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: (i + 1) * 100, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: (i + 1) * 20, reasoning_output_tokens: 0, total_tokens: (i + 1) * 120 }, last_token_usage: { input_tokens: 100, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 20, reasoning_output_tokens: 0, total_tokens: 120 } }, rate_limits: null } });
    rows.push({ timestamp: at(ord), ordinal: ord++, type: 'event_msg', payload: { type: 'task_complete', turn_id: turnId, last_agent_message: turns[i].assistant } });
  }
  return rows.map(row => JSON.stringify(row)).join('\n') + '\n';
}

test('Codex: symlinked sessions/archived_sessions dirs and individual rollout symlinks are discovered and read', { ...posix, timeout: 60_000 }, async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'lectern-sym-codex-')));
  const work = path.join(root, 'work'), codexHome = path.join(root, 'codex-home'), relocated = path.join(root, 'relocated');
  const realSessionsDay = path.join(relocated, 'sessions', '2026', '12', '20');
  const realArchived = path.join(relocated, 'archived_sessions');
  const singleStore = path.join(root, 'single-store');
  await mkdir(work, { recursive: true });
  await mkdir(codexHome, { recursive: true });
  await mkdir(realSessionsDay, { recursive: true });
  await mkdir(realArchived, { recursive: true });
  await mkdir(singleStore, { recursive: true });
  // Relocate sessions/ and archived_sessions/ via symlinks while state_5.sqlite remains in codexHome.
  await symlink(path.join(relocated, 'sessions'), path.join(codexHome, 'sessions'));
  await symlink(realArchived, path.join(codexHome, 'archived_sessions'));
  // Add a cyclic symlink and a broken symlink inside sessions/ to ensure find -L never loops or fails.
  await symlink(path.join(relocated, 'sessions'), path.join(relocated, 'sessions', 'loop-back'));
  await symlink(path.join(relocated, 'missing.jsonl'), path.join(realSessionsDay, `rollout-2026-12-20T00-00-00-${randomUUID()}.jsonl`));

  const mainThread = randomUUID(), archivedThread = randomUUID(), singleLinkThread = randomUUID(), subThread = randomUUID(), sideThread = randomUUID();
  const mainName = `rollout-2026-12-20T10-00-00-${mainThread}.jsonl`;
  const mainPath = path.join(realSessionsDay, mainName);
  const mainText = codexRollout(mainThread, work, [
    { user: 'First symlink question', assistant: 'First symlink answer' },
    { user: 'Second symlink question', assistant: 'Second symlink answer' },
  ]);
  await writeFile(mainPath, mainText);
  // Archived (compressed if zstd is available) rollout inside symlinked archived_sessions/.
  const archName = `rollout-2026-12-20T09-00-00-${archivedThread}.jsonl`;
  const archPath = path.join(realArchived, archName);
  await writeFile(archPath, codexRollout(archivedThread, work, [{ user: 'Archived hello', assistant: 'Archived reply' }]));
  if (hasZstd) execFileSync('zstd', ['-q', '--rm', archPath]);
  // Individual rollout file symlinked into sessions/.
  const singleReal = path.join(singleStore, 'external-rollout.jsonl');
  const singleName = `rollout-2026-12-20T10-05-00-${singleLinkThread}.jsonl`;
  const singleLink = path.join(realSessionsDay, singleName);
  await writeFile(singleReal, codexRollout(singleLinkThread, work, [{ user: 'Single file symlink', assistant: 'Read via real inode' }]));
  await symlink(singleReal, singleLink);
  // Subagent rollout in symlinked sessions/.
  const subName = `rollout-2026-12-20T10-06-00-${subThread}.jsonl`;
  await writeFile(path.join(realSessionsDay, subName), codexRollout(subThread, work, [{ user: 'Sub work', assistant: 'Sub done' }], { parentThread: mainThread, threadSource: 'subagent' }));
  await writeFile(path.join(codexHome, 'session_index.jsonl'), JSON.stringify({ id: mainThread, thread_name: 'Symlinked Codex Thread', updated_at: '2026-12-20T10:10:00Z' }) + '\n');

  const savedHome = process.env.CODEX_HOME, savedSqlite = process.env.CODEX_SQLITE_HOME;
  process.env.CODEX_HOME = codexHome;
  delete process.env.CODEX_SQLITE_HOME;
  const transport = new Transport(undefined, {});
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', `lcxsym-${process.pid}`, ...args].map(q).join(' '), 'codex', undefined, undefined, { turns: 1, rows: 256 });
  t.after(async () => {
    if (savedHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = savedHome;
    if (savedSqlite === undefined) delete process.env.CODEX_SQLITE_HOME; else process.env.CODEX_SQLITE_HOME = savedSqlite;
    await backend.dispose();
    await transport.dispose();
    await rm(root, { recursive: true, force: true });
  });

  const workspace: Workspace = { id: 'codex-sym', name: 'work', kind: 'local', cwd: work, agent: 'codex' };
  const runSh = (script: string) => execFileSync('sh', ['-c', script], { env: { ...process.env, CODEX_HOME: codexHome } });

  // 1) Fallback scan without state_5.sqlite finds symlinked sessions and individual symlinked rollout.
  const withoutDb = await backend.discover(workspace);
  const byId = new Map(withoutDb.sessions.map(s => [s.id, s]));
  assert.equal(byId.get(mainThread)?.title, 'Symlinked Codex Thread');
  assert.ok(byId.has(singleLinkThread), 'individual symlinked rollout is listed');
  assert.ok(!byId.has(subThread), 'subagent is not listed as top-level conversation');

  // 2) With state_5.sqlite present (pointing to logical symlinked rollout_path), discovery, replyProgress,
  //    live read, pagination, and turn index all work and agree on the target file's real inode.
  if (hasPythonSqlite) {
    const dbPath = path.join(codexHome, 'state_5.sqlite');
    const logicalMain = path.join(codexHome, 'sessions/2026/12/20', mainName);
    const logicalSingle = path.join(codexHome, 'sessions/2026/12/20', singleName);
    execFileSync('python3', ['-u', '-c', `import json, sqlite3, sys
c = sqlite3.connect(sys.argv[1])
c.execute('create table threads (id text primary key, rollout_path text, cwd text, name text, title text, preview text, first_user_message text, updated_at_ms integer, recency_at_ms integer, archived integer, attached_thread_parent_id text, thread_source text, source text)')
for row in json.loads(sys.argv[2]):
    c.execute('insert into threads values (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, null, ?, ?)', row)
c.commit()`, dbPath, JSON.stringify([
      [mainThread, logicalMain, work, 'DB Symlinked Thread', 'DB Symlinked Thread', 'First symlink question', 'First symlink question', 1797761400000, 1797761400000, 'cli', 'cli'],
      [singleLinkThread, logicalSingle, work, 'Single Link Thread', 'Single Link Thread', 'Single file symlink', 'Single file symlink', 1797761500000, 1797761500000, 'cli', 'cli'],
    ])]);
    const withDb = await backend.discover(workspace);
    const dbMain = withDb.sessions.find(s => s.id === mainThread)!;
    const dbSingle = withDb.sessions.find(s => s.id === singleLinkThread)!;
    assert.equal(dbMain.title, 'DB Symlinked Thread');
    assert.equal(dbSingle.replyProgress?.inode, String((await stat(singleReal)).ino), 'replyProgress uses target inode for symlinked rollout file');
  }

  // 3) Read content & paginate older turns through symlinked sessions/ and symlinked file.
  const first = await backend.readSession(workspace, mainThread);
  assert.ok(first.jsonl.length > 0, 'symlinked Codex session content is read');
  const display = new MessageDisplay(mainThread);
  display.ingestJsonl(first.jsonl, true, !!first.olderCursor);
  if (first.olderCursor) {
    const older = await backend.readOlderHistory(workspace, mainThread, first.olderCursor, 1);
    display.prependCompleteHistory([older]);
  }
  const texts = display.getMessages().map(m => m.text);
  assert.ok(texts.some(txt => txt.includes('First symlink answer')));
  assert.ok(texts.some(txt => txt.includes('Second symlink answer')));

  // 4) Single symlinked file reports real target inode across window, older, turnIndex, and goal probes.
  const realSingleIno = String((await stat(singleReal)).ino);
  const singleWin = decodeCodexWindow(runSh(codexWindowScript(singleLinkThread, undefined)));
  assert.equal(singleWin.missing, false);
  assert.equal(singleWin.inode, realSingleIno);
  assert.equal(decodeCodexOlder(runSh(codexOlderScript(singleWin.file, realSingleIno, singleWin.size, 65536)), singleWin.size, 65536).changed, false);
  assert.match(runSh(codexTurnIndexScript(q(singleWin.file), { before: singleWin.size, inode: realSingleIno })).toString(), /^ok\n/);
  assert.equal(parseCodexGoalBefore(runSh(codexGoalBeforeScript(singleWin.file, realSingleIno, singleWin.size)).toString()), undefined);

  // 5) Archived (and .zst) rollout inside symlinked archived_sessions/ is found and readable.
  const archWin = decodeCodexWindow(runSh(codexWindowScript(archivedThread, undefined)));
  assert.equal(archWin.missing, false);
  assert.match(archWin.data.toString('utf8'), /Archived reply/);

  // 6) Subagents & /btw side chat discovery work through symlinked sessions/.
  const subs = parseCodexSubagents(runSh(codexSubagentsScript([mainThread], mainName)).toString(), [mainThread]);
  assert.deepEqual(subs.map(s => s.id), [subThread]);
  const mark = runSh(sideMarkScript()).toString().trim();
  const sideName = `rollout-2026-12-20T10-07-00-${sideThread}.jsonl`;
  await writeFile(path.join(realSessionsDay, sideName), codexRollout(sideThread, work, [{ user: 'Quick side q', assistant: 'Quick side answer' }], { threadSource: 'tui_side_chat', forkedFrom: mainThread }));
  const sideParsed = parseSideAnswer(runSh(sideAnswerScript(mainThread, mark)).toString());
  assert.equal(sideParsed.answer, 'Quick side answer');
  await rm(mark, { force: true });
});

test('Claude Code: symlinked projects dir, project slug dir, and transcript/subagent files all discover, read, paginate, and prove lineage', { ...posix, timeout: 60_000 }, async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'lectern-sym-claude-')));
  const cwd = path.join(root, 'workspace');
  const relocated = path.join(root, 'relocated-claude');
  await mkdir(cwd, { recursive: true });
  const slug = projectSlug(cwd);

  const makeTranscript = (sid: string, turns: [string, string][]) => {
    const lines: string[] = [];
    let parent: string | null = null;
    for (let i = 0; i < turns.length; i++) {
      const u = randomUUID(), a = randomUUID();
      const tsU = `2026-12-20T11:0${i}:00.000Z`, tsA = `2026-12-20T11:0${i}:05.000Z`;
      lines.push(JSON.stringify({ parentUuid: parent, isSidechain: false, sessionId: sid, cwd, type: 'user', uuid: u, timestamp: tsU, message: { role: 'user', content: turns[i][0] } }));
      lines.push(JSON.stringify({ parentUuid: u, isSidechain: false, sessionId: sid, cwd, type: 'assistant', uuid: a, timestamp: tsA, message: { id: `msg_${i}`, role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: turns[i][1] }] } }));
      parent = a;
    }
    return lines.join('\n') + '\n';
  };

  for (const mode of ['projects-link', 'slug-link', 'file-link'] as const) {
    const config = path.join(root, `cfg-${mode}`);
    const storage = path.join(relocated, mode);
    const sid = randomUUID(), subAgent = 'a1234567890abcdef';
    await mkdir(config, { recursive: true });

    let realTranscript: string;
    let realSidecar: string;
    let realSubagent: string;
    const logicalProject = path.join(config, 'projects', slug);

    if (mode === 'projects-link') {
      await mkdir(path.join(storage, slug, sid, 'subagents'), { recursive: true });
      await symlink(storage, path.join(config, 'projects'));
      realTranscript = path.join(storage, slug, `${sid}.jsonl`);
      realSidecar = path.join(storage, slug, sid, 'custom-title.json');
      realSubagent = path.join(storage, slug, sid, 'subagents', `agent-${subAgent}.jsonl`);
    } else if (mode === 'slug-link') {
      await mkdir(path.join(config, 'projects'), { recursive: true });
      await mkdir(path.join(storage, sid, 'subagents'), { recursive: true });
      await symlink(storage, logicalProject);
      realTranscript = path.join(storage, `${sid}.jsonl`);
      realSidecar = path.join(storage, sid, 'custom-title.json');
      realSubagent = path.join(storage, sid, 'subagents', `agent-${subAgent}.jsonl`);
    } else {
      await mkdir(path.join(logicalProject, sid, 'subagents'), { recursive: true });
      await mkdir(storage, { recursive: true });
      realTranscript = path.join(storage, 'real-main.jsonl');
      realSidecar = path.join(storage, 'real-title.json');
      realSubagent = path.join(storage, 'real-agent.jsonl');
      await symlink(realTranscript, path.join(logicalProject, `${sid}.jsonl`));
      await symlink(realSidecar, path.join(logicalProject, sid, 'custom-title.json'));
      await symlink(realSubagent, path.join(logicalProject, sid, 'subagents', `agent-${subAgent}.jsonl`));
    }

    // Write enough turns (>24 turns or padded) to test both live read + older page + turnIndex.
    const turns: [string, string][] = Array.from({ length: 26 }, (_, i) => [`Question ${mode} #${i}`, `Answer ${mode} #${i} ${'x'.repeat(200)}`]);
    await writeFile(realTranscript, makeTranscript(sid, turns));
    await writeFile(realSidecar, JSON.stringify({ customTitle: `Title-${mode}` }) + '\n');
    await writeFile(realSubagent, JSON.stringify({ parentUuid: null, isSidechain: true, sessionId: sid, agentId: subAgent, type: 'assistant', uuid: randomUUID(), timestamp: '2026-12-20T11:30:00.000Z', message: { id: 'm_sub', role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: 'demo.ts' } }] } }) + '\n');
    // Broken sibling symlink must not crash discovery.
    await symlink(path.join(storage, 'does-not-exist.jsonl'), path.join(logicalProject, `${randomUUID()}.jsonl`));

    fixtureClaudeConfig(config);
    const backend = new Backend({ tmuxSocket: `claudesym-${mode}-${process.pid}`, claudeCommand: 'false' });
    const workspace: Workspace = { id: `ws-${mode}`, name: 'workspace', kind: 'local', cwd };
    try {
      const scan = await backend.discoverHistoryProjects({ kind: 'local' });
      assert.ok(scan.projects.some(p => p.cwd === cwd && p.sessionCount === 1), `${mode}: discoverHistoryProjects finds project`);

      const discovery = await backend.discover(workspace);
      assert.equal(discovery.sessions.length, 1, `${mode}: discover lists session`);
      assert.equal(discovery.sessions[0].id, sid);
      assert.equal(discovery.sessions[0].title, `Title-${mode}`);
      const realIno = String((await stat(realTranscript)).ino);
      assert.equal(discovery.sessions[0].replyProgress?.inode, realIno, `${mode}: discovery inode matches real target`);

      const page = await backend.readSession(workspace, sid, false, [], true);
      assert.equal(page.transcriptPosition?.inode, realIno, `${mode}: live read inode matches real target`);
      assert.match(page.jsonl.toString('utf8'), new RegExp(`Answer ${mode} #25`));
      assert.ok(page.olderCursor, `${mode}: older page cursor available`);

      const older = await backend.readOlderHistory(workspace, sid, page.olderCursor!, 1);
      assert.match(older.jsonl.toString('utf8'), new RegExp(`Answer ${mode} #0`));

      // Incremental append through symlink works cleanly without reset.
      const extraUser = randomUUID();
      await appendFile(realTranscript, JSON.stringify({ parentUuid: null, isSidechain: false, sessionId: sid, cwd, type: 'user', uuid: extraUser, timestamp: '2026-12-20T12:00:00.000Z', message: { role: 'user', content: `Appended ${mode}` } }) + '\n');
      const live = await backend.readSession(workspace, sid);
      assert.equal(live.reset, false, `${mode}: incremental append does not reset`);
      assert.match(live.jsonl.toString('utf8'), new RegExp(`Appended ${mode}`));

      // Custom title read & subagent listing/reading/activity observer work through symlinks.
      const transport = new Transport();
      try {
        assert.equal(await readRecentCustomTitle(transport, workspace, sid, [discovery.sessions[0].path!]), `Title-${mode}`);
      } finally { await transport.dispose(); }

      const subList = await backend.listSubagents(workspace, sid);
      assert.deepEqual(subList.map(s => s.agentId), [subAgent], `${mode}: listSubagents works`);
      const subRead = await backend.readSubagent(workspace, sid, subAgent);
      assert.equal(subRead.missing, false);
      assert.match(subRead.jsonl.toString('utf8'), /demo\.ts/);
      const samples = decodeActivityFiles(execFileSync('/bin/sh', ['-c', readActivityFiles(sid, [logicalProject], [{ taskId: subAgent, kind: 'agent' }])]));
      assert.equal(samples.length, 1, `${mode}: activity observer reads symlinked subagent`);
      assert.match(samples[0].tail, /demo\.ts/);
    } finally {
      await backend.dispose();
    }
  }
  t.after(() => rm(root, { recursive: true, force: true }));
});

test('Antigravity and Usage scanning follow symlinked roots, directories, and transcript files', { ...posix, timeout: 60_000 }, async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'lectern-sym-all-')));
  const previous = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CODEX_HOME: process.env.CODEX_HOME, HOME: process.env.HOME };
  const fakeHome = path.join(root, 'home'), claudeCfg = path.join(root, 'claude'), codexCfg = path.join(root, 'codex');
  const realClaude = path.join(root, 'real-claude-projects'), realCodex = path.join(root, 'real-codex'), realAgyBrain = path.join(root, 'real-agy-brain');
  const claudeSid = randomUUID(), codexSid = randomUUID(), agySid = randomUUID();

  await mkdir(path.join(realClaude, '-work-app'), { recursive: true });
  await mkdir(path.join(realCodex, 'sessions', '2026', '12', '20'), { recursive: true });
  await mkdir(path.join(realAgyBrain, agySid, '.system_generated', 'logs'), { recursive: true });
  await mkdir(claudeCfg, { recursive: true });
  await mkdir(path.join(fakeHome, '.gemini', 'antigravity-cli'), { recursive: true });

  await symlink(realClaude, path.join(claudeCfg, 'projects'));
  await symlink(realCodex, codexCfg);
  await symlink(realAgyBrain, path.join(fakeHome, '.gemini', 'antigravity-cli', 'brain'));

  // Claude transcript (symlinked file inside symlinked projects/)
  const realClaudeFile = path.join(root, 'claude-leaf.jsonl');
  await writeFile(realClaudeFile, JSON.stringify({ type: 'assistant', cwd: '/work/app', timestamp: '2026-12-20T10:00:00.000Z', message: { id: 'msg_sym_1', model: 'claude-sonnet-5-5', usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 5 } } }) + '\n');
  await symlink(realClaudeFile, path.join(realClaude, '-work-app', `${claudeSid}.jsonl`));

  // Codex transcript (symlinked file inside symlinked CODEX_HOME)
  const realCodexFile = path.join(root, 'codex-leaf.jsonl');
  await writeFile(realCodexFile, codexRollout(codexSid, '/work/app', [{ user: 'hi', assistant: 'hello' }]));
  await symlink(realCodexFile, path.join(realCodex, 'sessions', '2026', '12', '20', `rollout-2026-12-20T10-00-00-${codexSid}.jsonl`));

  // Agy transcript (symlinked file inside symlinked brain/)
  const realAgyFile = path.join(root, 'agy-leaf.jsonl');
  const agyLines = [
    JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-20T10:00:00Z', content: '<USER_REQUEST>\nhi\n</USER_REQUEST>' }),
    JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-20T10:00:05Z', model: 'gemini-4-neon', input_tokens: 50, cache_read_tokens: 10, output_tokens: 20, content: 'hello back' }),
  ].join('\n') + '\n';
  await writeFile(realAgyFile, agyLines);
  await symlink(realAgyFile, path.join(realAgyBrain, agySid, '.system_generated', 'logs', 'transcript.jsonl'));

  Object.assign(process.env, { CLAUDE_CONFIG_DIR: claudeCfg, CODEX_HOME: codexCfg, HOME: fakeHome });
  const transport = new Transport();
  t.after(async () => {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await transport.dispose();
    await rm(root, { recursive: true, force: true });
  });

  // Agy scripts dereference symlinked transcript.jsonl consistently to target inode.
  const realAgyIno = String((await stat(realAgyFile)).ino);
  const runAgy = (script: string) => execFileSync('sh', ['-c', script], { env: { ...process.env, HOME: fakeHome } });
  const agyWin = decodeWindow(runAgy(transcriptWindowScript(agyTranscriptPath(agySid), undefined)));
  assert.equal(agyWin.missing, false);
  assert.equal(agyWin.inode, realAgyIno);
  assert.match(agyWin.data.toString('utf8'), /hello back/);
  const agyProg = parseAgyReplyProgress(runAgy(agyReplyProgressScript([{ conversation: agySid, after: 0 }])).toString()).get(agySid)!;
  assert.equal(agyProg.inode, realAgyIno);
  assert.equal(agyProg.completedThrough, Buffer.byteLength(agyLines));
  assert.match(runAgy(agyTurnIndexScript(agyTranscriptPath(agySid), { before: Buffer.byteLength(agyLines), inode: realAgyIno }, 0)).toString(), /^ok\n/);

  // Usage scanning across all 3 CLIs lists real target size/inode and reads token requests.
  const target = { kind: 'local' as const };
  for (const [cli, expectedFile, expectedIno] of [
    ['claude', realClaudeFile, String((await stat(realClaudeFile)).ino)],
    ['codex', realCodexFile, String((await stat(realCodexFile)).ino)],
    ['agy', realAgyFile, realAgyIno],
  ] as const) {
    const listing = await listUsageFiles(transport, target, cli);
    assert.equal(listing.files.length, 1, `${cli}: usage list finds symlinked file`);
    assert.equal(listing.files[0].inode, expectedIno, `${cli}: usage list uses target inode`);
    assert.equal(listing.files[0].size, (await stat(expectedFile)).size, `${cli}: usage list uses target size`);
    const [read] = await readUsageFiles(transport, target, [{ path: listing.files[0].path, offset: 0, size: listing.files[0].size }], cli);
    assert.equal(read.missing, undefined, `${cli}: usage read succeeds through symlink`);
    assert.equal(read.requests.length, 1, `${cli}: usage read parses request`);
  }
});
