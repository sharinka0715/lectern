// Antigravity CLI's composer: its own slash commands and skills, images attached by path, @-mentions as text.
import test from 'node:test';
import { agyRead } from '../src/agy/adapter';
import assert from 'node:assert/strict';
import { agyCommandPolicy, agyMatchingCommands, agySkillItems } from '../src/shared/agy-commands';
import { matchingCommands } from '../src/shared/completion-commands';
import { agyImageMentions, agyPastedPath } from '../src/agy/attachments';
import { assertAgySendable } from '../src/agy/commands';
import { parseAgyScreen, agyLastTurn, composerSpan } from '../src/agy/screen';
import { translateLines, type TranscriptLine } from '../src/agy/transcript';
import { MessageDisplay } from '../src/core/message-display';
import { ComposerCompletions } from '../src/backend/composer-completions';
import type { CompletionItem, Workspace } from '../src/shared/types';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isolateTmux } from './helpers/private-tmux';
import { ROUND_TRIP_MS, slowLink } from './helpers/slow-link';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { AgyBackend } from '../src/agy/backend';
import { startGateway } from '../scripts/agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from '../scripts/agy-matrix/sandbox.mjs';

test('agy commands: its built-ins go out, panels stay in the terminal, any other name must be a skill', () => {
  for (const text of ['/compact', '/clear', '/new', '/rename x', '/plan do it', '/grill-me', '/learn', '/schedule every day', '/browser open it',
    '/swarm split it', '/antigravity-guide how', '/goal ship it']) assert.equal(agyCommandPolicy(text).kind, 'send', text);
  for (const text of ['/thinking', '/title', '/codesearch foo', '/cs foo', '/config', '/skills', '/help', '/credentials'])
    assert.equal(agyCommandPolicy(text).kind, 'block', text);
  // agy would run /automation as /agy-customizations (the closest name in its menu): only a skill of the machine goes out.
  assert.deepEqual(agyCommandPolicy('/automation hi'), { kind: 'installed', name: 'automation' });
  assert.deepEqual(agyCommandPolicy('/my-skill review'), { kind: 'installed', name: 'my-skill' });
  // Claude Code's commands are nothing special here.
  for (const name of ['cost', 'init', 'security-review', 'todos']) assert.equal(agyCommandPolicy(`/${name}`).kind, 'installed', name);
  assert.equal(agyCommandPolicy('/tmp/x is a path').kind, 'text');
  // The main process checks the name against the machine's skills (controller.assertSendable).
  assert.equal(assertAgySendable('/my-skill review'), 'my-skill');
  assert.equal(assertAgySendable('/plan it'), undefined);
  assert.equal(assertAgySendable('hello'), undefined);
  assert.throws(() => assertAgySendable('/codesearch foo'), /terminal|终端/);
});

test('agy commands: the / list is agy\'s built-ins and the machine\'s skills, not Claude Code\'s', () => {
  const all = agyMatchingCommands('').map(item => item.value);
  assert.deepEqual(all.slice(0, 8), ['compact', 'model', 'effort', 'rewind', 'fork', 'btw', 'goal', 'plan']);
  for (const name of ['grill-me', 'learn', 'clear', 'rename', 'antigravity-guide']) assert.ok(all.includes(name), name);
  for (const name of ['cost', 'init', 'review', 'security-review', 'todos', 'context', 'thinking', 'codesearch', 'automation']) assert.ok(!all.includes(name), name);
  const skills: CompletionItem[] = [{ value: 'proj-skill', kind: 'command', source: 'project' }, { value: 'tools:lint', kind: 'command', source: 'plugin' }];
  assert.deepEqual(agyMatchingCommands('pro', skills).map(item => item.value), ['proj-skill']);
  assert.deepEqual(agyMatchingCommands('lint', skills).map(item => [item.value, item.source]), [['tools:lint', 'plugin']]);
  assert.deepEqual(agyMatchingCommands('pl').map(item => item.value), ['plan']);
  // Claude Code's list is as before.
  assert.ok(matchingCommands('').some(item => item.value === 'security-review'));
  assert.ok(!matchingCommands('').some(item => item.value === 'grill-me'));
});

test('agy skills: agy -p /skills --output-format json, without the skills agy ships', () => {
  const output = JSON.stringify({ conversation_id: '', status: 'SUCCESS', response: '…', command: { name: 'skills', data: { skills: [
    { name: 'agy-customizations', path: '/home/user/.gemini/antigravity-cli/builtin/skills/agy-customizations/SKILL.md', builtin: true },
    { name: 'automation', path: '/home/user/.gemini/antigravity-cli/builtin/skills/automation/SKILL.md', builtin: true },
    { name: 'proj-skill', path: '/repo/.agents/skills/proj-skill/SKILL.md', builtin: false },
    { name: 'user-skill', path: '/home/user/.gemini/skills/user-skill/SKILL.md', builtin: false },
    { name: 'shared-skill', path: '/home/user/.agents/skills/shared-skill/SKILL.md', builtin: false },
    { name: 'tools:lint', path: '/home/user/.gemini/antigravity-cli/plugins/tools/skills/lint/SKILL.md', builtin: false },
    { name: 'bad name; rm', path: '/x/SKILL.md', builtin: false }] } } });
  assert.deepEqual(agySkillItems(output + '\n', '/home/user').map(item => [item.value, item.source]),
    [['proj-skill', 'project'], ['user-skill', 'user'], ['shared-skill', 'user'], ['tools:lint', 'plugin']]);
  assert.throws(() => agySkillItems('Authentication required. Please visit the URL to log in:', '/home/user'));
  assert.throws(() => agySkillItems(JSON.stringify({ command: { name: 'model', data: {} } }), '/home/user'));
});

test('agy images: mentioned images are pasted by path, as a terminal pastes a dropped file', () => {
  assert.deepEqual(agyImageMentions('look @shots/a.PNG and @"/tmp/x y/b.jpeg" not @notes.txt or @~/c.webp', '/repo'),
    ['/repo/shots/a.PNG', '/tmp/x y/b.jpeg', '~/c.webp']);
  assert.deepEqual(agyImageMentions('mail me@example.png? no: a@b.png is not a mention'), []); // private-info: allow (not addresses)
  assert.equal(agyPastedPath('/tmp/x y/it\'s (1).png'), '/tmp/x\\ y/it\\\'s\\ \\(1\\).png');
  assert.equal(agyPastedPath('~/截图 一.png'), '~/截图\\ 一.png');
});

const wide = '─'.repeat(120), half = '─'.repeat(60);
test('agy screen: attachments above the box and the tip under the busy row do not hide the reply running', () => {
  const busy = [half, '> HOLD please', '  Starting a slow reply', '⣾  Generating...', '└ Tip: Use /feedback to share your experience with the team.',
    '  ▸ 📎 2 media attached  (ctrl+o to expand)', wide, '> queued with image', wide, 'esc to cancel                    Fake Model'].join('\n');
  const parsed = parseAgyScreen(busy);
  assert.equal(parsed.busy?.label, 'Generating...');
  assert.equal(parsed.attachments, 2);
  assert.deepEqual(composerSpan(busy), { top: 5, footer: 8 }, 'bind the attachment row without the live spinner');
  assert.equal(parsed.composer?.text, 'queued with image');
  assert.equal(agyLastTurn(busy.replace('> HOLD please', '\x1b[1;34m> HOLD please\x1b[0m'))?.text, 'Starting a slow reply');
  const idle = [half, '> hi', '  REPLY to: hi', '  ▸ 📎 1 media attached (file, 70 B, image/png)  (ctrl+o to expand)', wide, '>', wide, '? for shortcuts'].join('\n');
  assert.equal(parseAgyScreen(idle).attachments, 1);
  assert.equal(parseAgyScreen(idle).composer?.empty, true);
  assert.equal(parseAgyScreen(idle).busy, undefined);
  assert.equal(parseAgyScreen([half, '> hi', '  REPLY to: hi', wide, '>', wide, '? for shortcuts'].join('\n')).attachments, undefined);
  // An attached GIF leaves a grey note in the empty box.
  const gif = parseAgyScreen(idle.replace(`${wide}\n>\n`, `${wide}\n> GIF converted to PNG (first frame only) — models don't support animated GIFs\n`));
  assert.deepEqual([gif.attachments, gif.composer?.empty], [1, true]);
});

const conversation = 'd3d92d3d-e127-4caa-9b9a-0f8ea6113061';
function promptLines(steps: object[]): TranscriptLine[] {
  let offset = 0;
  return steps.map(step => { const text = JSON.stringify(step); const line = { text, offset }; offset += Buffer.byteLength(text) + 1; return line; });
}
const uploaded = (n: number) => `/home/user/.gemini/antigravity-cli/brain/${conversation}/.user_uploaded/uploaded_media_${n}.png`;
const prompt = (step: number, text: string, media: number[]) => ({ step_index: step, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE',
  created_at: '2026-12-09T10:13:15Z', content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe user has uploaded ${media.length} image(s)\n</ADDITIONAL_METADATA>`,
  media: media.map(n => ({ mime_type: 'image/png', uri: uploaded(n) })) });
const reply = (step: number) => ({ step_index: step, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: 'ok' });

test('agy transcript: images attached in the terminal show on the prompt; those Lectern attached show as their mentions', () => {
  const display = new MessageDisplay(conversation);
  const records = translateLines(promptLines([prompt(0, 'what is this', [1]), reply(1), prompt(2, 'compare @/tmp/a.png @/tmp/b.png', [2, 3]), reply(3)]),
    { conversation, cwd: '/repo' });
  display.ingestJsonl(records.map(record => JSON.stringify(record)).join('\n') + '\n', true, false);
  const users = display.getMessages().filter(message => message.role === 'user');
  assert.deepEqual(users.map(message => message.text), ['what is this', 'compare @/tmp/a.png @/tmp/b.png']);
  assert.deepEqual(users[0].attachments?.map(file => [file.name, file.path, file.image]), [['uploaded_media_1.png', uploaded(1), true]]);
  assert.equal(users[1].attachments, undefined);
});

test('agy completions: each folder lists its own CLI\'s commands; agy\'s skills are read once and shared by requests', async () => {
  let reads = 0, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const files = { complete: async () => [] };
  const completions = new ComposerCompletions({} as never, files, async () => { reads++; await gate; return [{ value: 'proj-skill', kind: 'command', source: 'project' }]; });
  const agy: Workspace = { id: 'agy', name: 'agy', kind: 'local', cwd: '/repo', agent: 'agy' };
  completions.prefetchFiles(agy);
  // A request cancelled meanwhile (the next keystroke) leaves the read going for the next one.
  const first = completions.query(agy, 'primary', 'r1', { kind: 'slash', prefix: 'pr' });
  completions.cancel('primary', 'r1');
  assert.deepEqual(await first, []);
  const second = completions.query(agy, 'primary', 'r2', { kind: 'slash', prefix: 'pr' });
  release();
  assert.deepEqual((await second).map(item => item.value), ['proj-skill']);
  assert.equal(reads, 1);
  assert.equal(await completions.isInstalled(agy, 'Proj-Skill'), true);
  assert.equal(reads, 1);
  // Not among them: read again before saying no, unless just read.
  assert.equal(await completions.isInstalled(agy, 'automation'), false);
  assert.equal(reads, 1);
  const now = Date.now;
  try {
    Date.now = () => now() + 10_000;
    assert.equal(await completions.isInstalled(agy, 'automation'), false);
    assert.equal(reads, 2);
  } finally { Date.now = now; }
  const all = (await completions.query(agy, 'secondary', 'r3', { kind: 'slash', prefix: '' })).map(item => item.value);
  assert.ok(all.includes('grill-me') && all.includes('proj-skill') && !all.includes('security-review'));
});

test('agy completions: an unreadable skill list leaves the built-ins and refuses to vouch for a name', async () => {
  const completions = new ComposerCompletions({} as never, { complete: async () => [] }, async () => { throw new Error('agy is not signed in'); });
  const agy: Workspace = { id: 'agy', name: 'agy', kind: 'local', cwd: '/repo', agent: 'agy' };
  assert.deepEqual((await completions.query(agy, 'primary', 'r1', { kind: 'slash', prefix: 'gri' })).map(item => item.value), ['grill-me']);
  await assert.rejects(completions.isInstalled(agy, 'proj-skill'));
});

const agy = findAgy();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const until = async <T>(read: () => Promise<T | undefined>, what: string, timeoutMs = 30000): Promise<T> => {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
};
const skill = (dir: string, name: string) => { mkdirSync(join(dir, name), { recursive: true }); writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: A test skill\n---\nDo ${name}.\n`); };

for (const latency of [0, ROUND_TRIP_MS]) test(`agy composer with a real agy: its skills, images attached by path, @-mentions and skills as text${latency ? `, ${latency} ms before each command as over SSH` : ''}`, { skip: !agy && 'agy is not installed', timeout: 240000 }, async () => {
  const gateway = await startGateway();
  const sandbox = agySandbox({ gatewayPort: gateway.port });
  const saved = Object.fromEntries(Object.keys(sandbox.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, sandbox.env);
  const socket = latency ? 'agycomposerlag' : 'agycomposer';
  const tmux = isolateTmux(socket);
  const transport = new Transport(undefined, {});
  const backend = new AgyBackend(slowLink(transport, latency), (...args) => ['tmux', '-L', socket, ...args].map(q).join(' '), socket, agy!);
  const folder = sandbox.folder('project');
  sandbox.trust([folder.path]);
  skill(join(folder.path, '.agents', 'skills'), 'proj-skill');
  skill(join(sandbox.home, '.gemini', 'skills'), 'user-skill');
  writeFileSync(join(folder.path, 'pic.png'), PNG);
  writeFileSync(join(folder.path, 'notes.txt'), 'notes\n');
  mkdirSync(join(sandbox.root, 'shots here'));
  const outside = join(sandbox.root, 'shots here', "it's (1).png");
  writeFileSync(outside, PNG);
  const workspace: Workspace = { id: 'agy-folder', name: 'project', kind: 'local', cwd: folder.path, agent: 'agy' };
  try {
    const skills = await backend.skillCatalog(workspace);
    assert.deepEqual(skills.map(item => [item.value, item.source]).sort(), [['proj-skill', 'project'], ['user-skill', 'user']]);
    const { id } = await backend.createSession(workspace);
    const read = () => backend.readSession(workspace, id);
    await until(async () => { const result = await read(); return result.active && agyRead(result)?.screen.composer?.empty ? result : undefined; }, 'an idle box');
    const answered = (text: string) => until(async () => gateway.requests.find(request => !request.title && request.request === text), `the request ${text}`)
      .catch(async error => { throw new Error(`${error.message}; requests: ${JSON.stringify(gateway.requests)}; screen:\n${(await read()).terminalFrame?.ansi.replace(/\x1b\[[0-9;:]*m/g, '')}`); });
    // Both images go out with the message as images; the text keeps their mentions, the @-mention of a text file stays text.
    const message = `compare @pic.png with @"${outside}" and read @notes.txt`;
    await backend.sendMessage(workspace, id, message);
    assert.deepEqual((await answered(message)).media, ['image/png', 'image/png']);
    // A skill of the machine goes out as typed (agy expands it), not as a similar command.
    await backend.sendMessage(workspace, id, '/proj-skill hi');
    await answered('/proj-skill hi');
    // An image agy does not take: nothing is sent and agy's box is left empty, without attachments.
    const before = gateway.requests.length;
    await until(async () => agyRead(await read())?.screen.composer?.empty && !agyRead(await read())?.screen.busy || undefined, 'the reply to end');
    // Also fail after a previous, valid attachment. The next message must not inherit that image.
    const missing = latency ? 'see @pic.png and @/nonexistent/x.png' : 'see @/nonexistent/x.png';
    await assert.rejects(backend.sendMessage(workspace, id, missing), /x\.png/);
    const after = await until(async () => { const screen = agyRead(await read())?.screen; return screen?.composer?.empty && !screen.attachments ? screen : undefined; }, 'an empty box');
    assert.equal(after.attachments, undefined);
    assert.equal(gateway.requests.length, before);
    await backend.sendMessage(workspace, id, 'after the missing image');
    assert.deepEqual((await answered('after the missing image')).media, []);
  } finally {
    await transport.dispose();
    // agy writes its caches as it quits: the sandbox goes once it has.
    await stopAgyServer(tmux);
    tmux.cleanup();
    sandbox.remove();
    await gateway.close();
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

test('agy composer: its placeholders name Antigravity, not Claude Code', async () => {
  const { composerPlaceholder } = await import('../src/renderer/composer-state');
  const base = { workspace: true, sessionId: true, snapshot: true, paneId: true, canSend: false, inTurn: false, terminalLocked: false,
    draftOccupied: false, settingBusy: false, trustBusy: false, questionBusy: false, rewind: false, busy: false, permission: false, status: 'working' as const };
  assert.equal(composerPlaceholder({ ...base, canSend: true, status: 'idle', agent: 'agy' }), '和 Antigravity 聊聊你的想法…');
  assert.equal(composerPlaceholder({ ...base, canSend: true, status: 'idle' }), '和 Claude 聊聊你的想法…');
  assert.equal(composerPlaceholder({ ...base, sessionId: false, draft: true, agent: 'agy' }), '输入第一条消息，发送后才启动 Antigravity CLI…');
  assert.equal(composerPlaceholder({ ...base, permission: true, agent: 'agy' }), 'Antigravity 在等待工具授权，请在上方选择…');
  assert.equal(composerPlaceholder({ ...base, terminalLocked: true, agent: 'agy' }), '终端接管中，结束接管后恢复聊天…');
  assert.equal(composerPlaceholder({ ...base, hostBlocked: 'no tmux', agent: 'agy' }), 'no tmux');
});
