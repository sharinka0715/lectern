// The CLIs Lectern knows (shared/cli-kinds.ts): Claude Code, Antigravity CLI and Codex CLI, which has no backend yet.
// Stored records keep `agent` absent for Claude Code; a codex folder is accepted when read and refused when used.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CLI_KINDS, SHOWN_CLIS, agentField, cliOf, isCliAgent } from '../src/shared/cli-kinds';
import { agentWords, assistantName, cliName } from '../src/shared/i18n';
import { quitWords } from '../src/shared/quit';
import { isMissingToolsError, missingTools, missingToolsMessage, toolName, type HostTools } from '../src/shared/host-tools';
import { CLI_COMMANDS, sendableCommand } from '../src/shared/cli-commands';
import { validateWorkspace } from '../src/backend/transport';
import { WorkspaceStore } from '../src/main/store';
import { loadDesktopState, desktopPreferencesKey } from '../src/renderer/desktop-state';
import { agentLabel, CLI_DISPLAY } from '../src/renderer/agents';
import { composerPlaceholder } from '../src/renderer/composer-state';
import { cliScreen } from '../src/backend/cli-screen';
import { Backend } from '../src/backend';
import type { Workspace } from '../src/shared/types';

const folder: Workspace = { id: 'w1', name: 'shared', kind: 'local', cwd: '/home/user/project' };

test('absent is Claude Code; every other CLI is stored by its name', () => {
  assert.deepEqual([cliOf({}), cliOf({ agent: 'agy' }), cliOf({ agent: 'codex' }), cliOf(undefined)], ['claude', 'agy', 'codex', 'claude']);
  assert.deepEqual(CLI_KINDS.map(agentField), [{}, { agent: 'agy' }, { agent: 'codex' }]);
  assert.equal(isCliAgent('claude'), false);
  assert.equal(isCliAgent('codex'), true);
  // Every CLI has a backend, and a view of its own.
  assert.deepEqual([...SHOWN_CLIS], ['claude', 'agy', 'codex']);
});

test('names as shown: {cli}, {assistant} and the tab', () => {
  assert.deepEqual(agentWords('codex'), { cli: 'Codex CLI', assistant: 'Codex' });
  assert.deepEqual(agentWords('claude'), {});
  assert.deepEqual(agentWords(undefined), {});
  assert.deepEqual([cliName('codex'), assistantName('codex'), agentLabel('codex')], ['Codex CLI', 'Codex', 'Codex']);
  assert.deepEqual([cliName(), assistantName('agy'), agentLabel('claude')], ['Claude Code', 'Antigravity', 'Claude Code']);
  const base = { workspace: true, sessionId: true, snapshot: true, paneId: true, canSend: true, inTurn: false, terminalLocked: false,
    draftOccupied: false, settingBusy: false, trustBusy: false, questionBusy: false, rewind: false, busy: false, permission: false, status: 'idle' as const };
  assert.equal(composerPlaceholder({ ...base, agent: 'codex' }), '和 Codex 聊聊你的想法…');
  assert.equal(composerPlaceholder({ ...base, sessionId: false, draft: true, agent: 'codex' }), '输入第一条消息，发送后才启动 Codex CLI…');
  assert.equal(composerPlaceholder({ ...base, sessionId: false, draft: true }), '输入第一条消息，发送后才启动 Claude Code…');
  assert.equal(CLI_DISPLAY.claude.replyHtml, false);
  assert.equal(CLI_DISPLAY.agy.turnTasks, true);
});

test('the quit dialog names the one CLI, or all of them in order', () => {
  assert.deepEqual(quitWords([{}, {}]), {});
  assert.deepEqual(quitWords([{ agent: 'codex' }]), { cli: 'Codex CLI', assistant: 'Codex' });
  assert.equal(quitWords([{ agent: 'agy' }, {}]).cli, 'Claude Code 或 Antigravity CLI');
  assert.equal(quitWords([{ agent: 'codex' }, {}]).cli, 'Claude Code 或 Codex CLI');
  assert.equal(quitWords([{ agent: 'codex' }, { agent: 'agy' }, {}]).cli, 'Claude Code、Antigravity CLI 或 Codex CLI');
});

test('host tools: codex is a tool of its own (missing where the probe found none)', () => {
  const tools: HostTools = { system: 'Linux', distro: [], managers: [], root: false,
    tmux: { path: '/usr/bin/tmux' }, claude: { path: '/usr/bin/claude' }, agy: { path: '/usr/bin/agy' } };
  assert.equal(toolName('codex'), 'Codex CLI');
  assert.deepEqual(missingTools(tools, ['codex']), ['codex']);
  assert.deepEqual(missingTools(tools, ['claude', 'agy']), []);
  const message = missingToolsMessage(undefined, ['codex']);
  assert.match(message, /Codex CLI/);
  assert.equal(isMissingToolsError(message), true);
  assert.equal(isMissingToolsError(missingToolsMessage('gpu', ['claude'])), true);
  assert.equal(isMissingToolsError(missingToolsMessage('gpu', ['agy'])), true);
});

test('commands: each CLI its own (Codex CLI: shared/codex-commands.ts, tests/codex-commands.test.ts)', () => {
  assert.equal(CLI_COMMANDS.claude.policy('/compact').kind, 'send');
  assert.equal(CLI_COMMANDS.agy.policy('/codesearch x').kind, 'block');
  assert.deepEqual(CLI_COMMANDS.codex.policy('hello'), { kind: 'text' });
  assert.equal(CLI_COMMANDS.codex.policy('/status').kind, 'block');
  assert.throws(() => sendableCommand('codex', '/status'), /Codex CLI/);
  assert.equal(CLI_COMMANDS.codex.policy('/compact').kind, 'send');
  assert.ok(CLI_COMMANDS.codex.matching('').some(item => item.value === 'side') && !CLI_COMMANDS.codex.matching('').some(item => item.value === 'context'));
  assert.equal(sendableCommand('agy', '/my-skill go'), 'my-skill');
  assert.equal(sendableCommand('claude', 'plain text'), undefined);
});

test('stored folders and machines: old files read the same, codex ones are kept, unknown CLIs refused', async () => {
  assert.equal(validateWorkspace({ ...folder, agent: 'codex' }).agent, 'codex');
  assert.throws(() => validateWorkspace({ ...folder, agent: 'claude' as never }), /Invalid CLI/);
  assert.throws(() => validateWorkspace({ ...folder, agent: 'gemini' as never }), /Invalid CLI/);
  const directory = await mkdtemp(path.join(tmpdir(), 'lectern-cli-kinds-'));
  try {
    const saved = [folder, { ...folder, id: 'w2', agent: 'agy' }, { ...folder, id: 'w3', agent: 'codex' }];
    await writeFile(path.join(directory, 'workspaces.json'), JSON.stringify(saved));
    const store = new WorkspaceStore(directory);
    await store.load();
    assert.deepEqual(store.list().map(item => item.agent), [undefined, 'agy', 'codex']);
    assert.equal('agent' in store.list()[0], false);
    await store.save(store.get('w1'));
    assert.deepEqual(JSON.parse(await readFile(path.join(directory, 'workspaces.json'), 'utf8')), saved);
    assert.equal(store.find('missing'), undefined);
    assert.throws(() => store.get('missing'));
    const agy = store.find('w2')!;
    agy.agent = 'codex';
    assert.equal(store.find('w2')?.agent, 'agy', 'single lookups return defensive copies');
    await store.save(agy);
    assert.equal(store.find('w2')?.agent, 'codex');
    await store.remove('w2');
    assert.equal(store.find('w2'), undefined);
    assert.equal(store.find('w3')?.agent, 'codex');
  } finally { await rm(directory, { recursive: true, force: true }); }
  const prefs = (value: object) => loadDesktopState({ getItem: key => key === desktopPreferencesKey ? JSON.stringify(value) : null });
  const connections = [{ id: '1', name: 'a', host: 'a' }, { id: '2', name: 'b', host: 'b', agent: 'agy' }, { id: '3', name: 'c', host: 'c', agent: 'codex' }, { id: '4', name: 'd', host: 'd', agent: 'gemini' }];
  assert.deepEqual(prefs({ connections }).connections.map(row => row.id), ['1', '2', '3']);
  // A view that is not shown opens Claude Code's.
  assert.deepEqual([prefs({ sidebarAgent: 'agy' }).sidebarAgent, prefs({ sidebarAgent: 'codex' }).sidebarAgent, prefs({ sidebarAgent: 'gemini' }).sidebarAgent], ['agy', 'codex', 'claude']);
});

test('the controller reads another CLI\'s screen through its adapter; Claude Code\'s has none', () => {
  assert.equal(cliScreen(undefined), undefined);
  const screen = cliScreen({ kind: 'agy', read: { screen: { queued: ['next'], interrupted: false, busy: { text: 'Working' }, tasks: 2,
    composer: { text: '', empty: true, folded: false, bare: true } }, display: 'pane' } as never })!;
  assert.deepEqual([screen.kind, screen.busy(), screen.composerEmpty(), screen.settingsReady(), screen.tasks(), screen.display(), screen.status()],
    ['agy', true, true, false, 2, 'pane', 'working']);
  assert.deepEqual(screen.turnControls(undefined, { running: true, canStop: true, queued: screen.queued() }),
    { running: true, canStop: true, queued: ['next'], draftOccupied: false });
});

test('a codex folder goes to the Codex CLI backend; Claude Code only operations say so; an unknown CLI is refused', async () => {
  const backend = new Backend();
  try {
    const codex = { ...folder, agent: 'codex' as const };
    await assert.rejects(backend.bindSession(codex, 'id-1', '%1'), { message: 'Codex 对话暂不支持这个操作。' });
    await assert.rejects(backend.discover({ ...folder, agent: 'gemini' as never }), /Invalid CLI/);
    // The words Antigravity CLI conversations always had for these.
    await assert.rejects(backend.bindSession({ ...folder, agent: 'agy' }, 'id-1', '%1'), { message: 'Antigravity 对话暂不支持这个操作。' });
    assert.throws(() => backend.askBtw(folder, 'id-1', '%1', 100, 'why?'), { message: 'Claude 对话暂不支持这个操作。' });
  } finally { await backend.dispose(); }
});
