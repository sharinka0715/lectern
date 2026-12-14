// A conversation's settings file with a real Codex CLI (sandbox CODEX_HOME, loopback fake, private tmux): checked by
// Codex itself (--strict-config, no request), the model list read with it, a new chat and a resume started with it as a
// profile (src/codex/settings-file.ts), the profile taken away once Codex exits, a profile of CODEX_HOME's own by name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { CODEX_STATUS_ITEMS, CodexBackend } from '../src/codex/backend';
import { codexRead } from '../src/codex/adapter';
import { conversationSettingsKey } from '../src/shared/conversation-settings';
import type { ReadResult } from '../src/backend';
import type { Workspace } from '../src/shared/types';
import { setLocale } from '../src/shared/i18n';
import { DEMO_PLANS } from '../scripts/codex-matrix/plans.mjs';
import { codexWorld, skipWithoutCodex, until } from './helpers/codex-sandbox';

setLocale('zh-CN');
const idleBox = (result: ReadResult) => result.active && codexRead(result)?.screen.composer?.empty && !codexRead(result)?.screen.busy ? result : undefined;
/** Lectern's files in its private folder named `prefix…`. */
const privateFiles = (tmp: string, prefix: string) => existsSync(tmp) ? readdirSync(tmp).filter(name => name.startsWith('lectern-settings-'))
  .flatMap(dir => readdirSync(path.join(tmp, dir)).filter(name => name.startsWith(prefix))) : [];
/** Lectern's links in CODEX_HOME and copies in the private folder (the catalog copies for blocking questions aside). */
const staged = (home: string, tmp: string) => [...readdirSync(home).filter(name => name.startsWith('lectern-')),
  ...privateFiles(tmp, 'codex-').filter(name => !name.startsWith('codex-catalog-'))];

test('codex settings file: checked by Codex, the model list with it, new chats and resumes as a profile', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const world = await codexWorld({ tmux: 'cxsettings', fake: { plans: DEMO_PLANS }, extra: '[tui]\nstatus_line = ["model", "current-dir"]' });
  const { sandbox, fake } = world;
  const transport = new Transport(undefined, {});
  const settings = new Map<string, string | null>(), threads = new Map<string, string>();
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', 'cxsettings', ...args].map(q).join(' '), sandbox.binary, undefined, {
    codexConversations: () => threads, saveCodexConversation: async (session, thread) => { if (thread) threads.set(session, thread); else threads.delete(session); },
    settingsFile: (target, session) => settings.get(conversationSettingsKey(target, session)),
    saveSettingsFile: async (target, session, file, inherit) => { const key = conversationSettingsKey(target, session); if (!inherit || !settings.has(key)) settings.set(key, file); } });
  const workspace: Workspace = { id: 'codex-settings', name: 'work', kind: 'local', cwd: sandbox.work, agent: 'codex' };
  const custom = path.join(sandbox.home, 'chat.toml');
  // Blocking questions only (non-blocking ones turned off in Settings → Session): the catalog copy beside the profile.
  backend.setAsyncQuestions(false);
  try {
    // The file's state first, then Codex's own check: an unknown key at its line and column, in the user's path.
    assert.equal((await backend.inspectSettings(workspace, '~/none.toml')).error, '配置文件不存在。');
    writeFileSync(custom, 'model = "gpt-fake-mini"\nbogus_key = 1\n');
    const requests = fake.requests.length;
    const bad = await backend.validateSettings(workspace, '~/chat.toml');
    assert.equal(bad.validation.error, undefined);
    assert.deepEqual(bad.validation.issues, [{ file: '~/chat.toml', path: '2:1', message: 'unknown configuration field `bogus_key`' }]);
    writeFileSync(custom, 'model_context_window = "abc"\n');
    assert.match((await backend.validateSettings(workspace, custom)).validation.issues?.[0].message ?? '', /^invalid type: string "abc", expected i64/);
    // A good one: no issue, the model list with the file's model as the default; and a launch's warning names the
    // status lines Lectern's own replaces (config.toml's and the file's).
    writeFileSync(custom, 'model = "gpt-fake-mini"\nmodel_reasoning_effort = "low"\n[tui]\nstatus_line = ["model"]\n');
    const good = await backend.validateSettings(workspace, '~/chat.toml');
    assert.deepEqual([good.validation.error, good.validation.issues], [undefined, undefined]);
    assert.deepEqual([good.catalog?.defaults.model, good.catalog?.defaults.effort], ["gpt-fake-mini", "low"], JSON.stringify(good.catalog?.defaults));
    assert.equal(fake.requests.length, requests, 'the checks made no model request');
    assert.deepEqual(fake.external, [], 'nor went anywhere else');
    assert.deepEqual(staged(sandbox.codexHome, sandbox.tmp), [], 'the checks left nothing behind');
    const warning = await backend.inspectSettings(workspace, '~/chat.toml', true);
    assert.deepEqual(warning.overrides.map(source => [source.file, source.items.map(item => [item.key, item.userValue, item.lecternValue])]), [
      [path.join(sandbox.codexHome, 'config.toml'), [['tui.status_line', '["model","current-dir"]', JSON.stringify(CODEX_STATUS_ITEMS)]]],
      ['~/chat.toml', [['tui.status_line', '["model"]', JSON.stringify(CODEX_STATUS_ITEMS)]]]]);

    // A new chat with it: Codex runs on the file's model and level, Lectern's status line kept (it names the thread).
    const created = await backend.createSession(workspace, undefined, {}, '~/chat.toml');
    const id = created.id;
    assert.equal(settings.get(conversationSettingsKey(workspace, id)), '~/chat.toml');
    const idle = await until(async () => { const result = idleBox(await backend.readSession(workspace, id)); return codexRead(result ?? {})?.screen.statusLine?.reasoning ? result : undefined; }, 'the new chat idle');
    assert.deepEqual([idle.statusLine?.modelId, codexRead(idle)?.screen.statusLine?.reasoning], ['gpt-fake-mini', 'low']);
    assert.ok(codexRead(idle)?.threadId, 'Lectern\'s status line items, not the file\'s');
    assert.equal(staged(sandbox.codexHome, sandbox.tmp).length, 3, 'the link, the copy and its pid while Codex runs');
    assert.equal(privateFiles(sandbox.tmp, 'codex-catalog-').length, 1, 'the catalog copy for blocking questions, with the profile');
    await backend.sendMessage(workspace, id, 'hello with a file');
    await until(() => fake.requests.find(request => request.kind === 'main' && JSON.stringify(request.body).includes('hello with a file')), 'the request');
    assert.equal(fake.requests.filter(request => request.kind === 'main').at(-1)?.model, 'gpt-fake-mini');
    const done = await until(async () => { const result = await backend.readSession(workspace, id); return result.jsonl.toString().includes('REPLY to: hello with a file') || idleBox(result) && fake.requests.length > requests ? idleBox(result) : undefined; }, 'the reply');
    // Codex's own saves go to the copy: the file and config.toml stay as they were.
    assert.equal(readFileSync(custom, 'utf8'), 'model = "gpt-fake-mini"\nmodel_reasoning_effort = "low"\n[tui]\nstatus_line = ["model"]\n');
    assert.doesNotMatch(readFileSync(sandbox.configFile, 'utf8'), /screen_reader/);
    // Closed: the watcher takes link and copy away.
    await backend.closeSession(workspace, id, done.session.paneId!, done.panePid!);
    await until(() => staged(sandbox.codexHome, sandbox.tmp).length === 0 || undefined, 'the profile gone after Codex exited', 15_000);
    await until(() => privateFiles(sandbox.tmp, 'codex-catalog-').length === 0 || undefined, 'the catalog copy gone too', 15_000);

    // Resumed with it again (the conversation keeps its file); then a profile CODEX_HOME has, used by its name.
    const resumed = await backend.resumeSession(workspace, id, false, '~/chat.toml');
    // Its status line names the level once the thread's settings are in (not at the first frame).
    const back = await until(async () => { const result = idleBox(await backend.readSession(workspace, id)); return codexRead(result ?? {})?.screen.statusLine?.reasoning === 'low' ? result : undefined; }, 'the resumed chat idle on the file\'s level');
    assert.equal(staged(sandbox.codexHome, sandbox.tmp).length, 3);
    await backend.closeSession(workspace, id, resumed.paneId!, back.panePid!);
    await until(() => staged(sandbox.codexHome, sandbox.tmp).length === 0 || undefined, 'gone again', 15_000);
    const work = path.join(sandbox.codexHome, 'work.config.toml');
    writeFileSync(work, 'model_reasoning_effort = "high"\n');
    const checked = (await backend.validateSettings(workspace, work)).validation;
    assert.deepEqual([checked.error, checked.issues], [undefined, undefined]);
    const own = await backend.createSession(workspace, undefined, {}, work);
    const ownIdle = await until(async () => { const result = idleBox(await backend.readSession(workspace, own.id)); return codexRead(result ?? {})?.screen.statusLine?.reasoning === 'high' ? result : undefined; }, 'the profile chat idle on its level');
    assert.deepEqual(staged(sandbox.codexHome, sandbox.tmp), [], 'nothing staged for a profile of its own');
    await backend.closeSession(workspace, own.id, own.paneId!, ownIdle.panePid!);
    assert.ok(readFileSync(work, 'utf8').startsWith('model_reasoning_effort = "high"\n'));
  } finally {
    assert.deepEqual(await world.cleanup(), []);
  }
});
