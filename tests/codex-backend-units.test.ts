// The pure parts of CodexBackend: what it pastes and how it checks the paste, the threads list's rows, the panes'
// options, the screen adapter, the status row and the permission mode, the slash commands, compressed pages.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { codexPasteLanded, codexPasteText, codexBoxRefusal, LARGE_PASTE } from '../src/codex/send';
import { codexThreadsQuery, parseCodexPanes, parseCodexThreads, codexAlive } from '../src/codex/discovery';
import { decodeCodexOlder, decodeCodexHead } from '../src/codex/read';
import { parseCodexScreen, type CodexComposer } from '../src/codex/screen';
import { codexScreenAdapter, type CodexRead } from '../src/codex/adapter';
import { codexCommandPolicy } from '../src/shared/codex-commands';
import { cliScreen } from '../src/backend/cli-screen';
import { CODEX_STATUS_LINE, codexLaunchArgs } from '../src/codex/backend';
import { codexExecutionMode } from '../src/codex/observation';

const SCREENS = path.join(import.meta.dirname, 'fixtures/codex/screens');
const screen = (name: string) => readFileSync(path.join(SCREENS, `${name}.ansi`), "utf8");
const box = (text: string, extra: Partial<CodexComposer> = {}): CodexComposer =>
  ({ text, empty: false, folded: false, prompt: '›', shell: false, span: { top: 0, bottom: 2 }, ruled: true, ...extra });

test('codex send: a leading space for / text, a trailing one after an @ or $ word; `!` a shell command; landing checks', () => {
  assert.equal(codexPasteText('hello'), 'hello');
  // `!` is a shell command, as in Claude Code: pasted as it is, Codex's box goes to shell mode.
  assert.equal(codexPasteText('!ls -la'), '!ls -la');
  assert.ok(codexPasteLanded(box('ls -la', { shell: true, prompt: '!' }), '!ls -la'));
  assert.ok(!codexPasteLanded(box('!ls -la'), '!ls -la'), 'not in shell mode: the box holds a prompt');
  assert.ok(codexPasteLanded(box('echo a\necho b', { shell: true, prompt: '!' }), '!echo a\necho b'));
  assert.equal(codexPasteText('/tmp/x is here'), ' /tmp/x is here');
  assert.equal(codexPasteText('/compact', true), '/compact');
  assert.equal(codexPasteText('look at @README'), 'look at @README ');
  assert.equal(codexPasteText('use $skill'), 'use $skill ');
  assert.equal(codexPasteText('cost is $5 total'), 'cost is $5 total');
  assert.equal(codexPasteText('a\r\nb'), 'a\nb');
  // Whole; wrapped (whitespace ignored); folded into its placeholder with the paste's character count.
  assert.ok(codexPasteLanded(box('hello  world'), 'hello world'));
  assert.ok(!codexPasteLanded(box('hello'), 'hello world'));
  const long = ' ' + 'é'.repeat(LARGE_PASTE);
  assert.ok(codexPasteLanded(box(`[Pasted Content ${LARGE_PASTE + 1} chars]`, { folded: true }), long));
  assert.ok(!codexPasteLanded(box(`[Pasted Content ${LARGE_PASTE} chars]`, { folded: true }), long));
  // A tall draft scrolled in the box: its rows are the paste's tail.
  const tall = Array.from({ length: 40 }, (_, i) => `row ${i}`).join('\n');
  assert.ok(codexPasteLanded(box(Array.from({ length: 20 }, (_, i) => `row ${i + 20}`).join('\n'), { folded: true }), tall));
  assert.ok(!codexPasteLanded(box('', { empty: true }), 'x'));
  // The box must be there, empty, with no list or shell mode open.
  assert.equal(codexBoxRefusal(parseCodexScreen(screen('idle-empty'))), undefined);
  assert.equal(codexBoxRefusal(parseCodexScreen(screen('draft-multiline'))), 'draft');
  assert.equal(codexBoxRefusal(parseCodexScreen(screen('approval-exec'))), 'no-box');
  assert.equal(codexBoxRefusal(parseCodexScreen(screen('shell-empty'))), 'shell');
});

test('codex threads list: what codex resume lists, by folder; rows read with their names', () => {
  const sql = codexThreadsQuery(["/home/user/it's"]);
  assert.match(sql, /archived = 0 and attached_thread_parent_id is null/);
  assert.match(sql, /not in \('subagent', 'guardian_review', 'tui_side_chat'\)/);
  assert.match(sql, /cwd in \('\/home\/user\/it''s'\)/);
  const rows = parseCodexThreads(JSON.stringify([
    { id: '01A2699B-AE0D-7603-A4DD-5BEAEF55E1FF', rollout_path: '/home/user/.codex/sessions/2026/12/12/rollout-x.jsonl', cwd: '/home/user/project/', name: 'Fake title', title: 'hello', preview: 'hello', updated_at_ms: 1765528540000 },
    { id: '01a2699b-ae0d-7603-a4dd-5beaef55e200', cwd: '/home/user/project', name: '', title: '  first\nmessage ', preview: 'first', recency_at_ms: 1765528600000 },
    { id: 'not-a-uuid', cwd: '/x' },
  ]))!;
  assert.deepEqual(rows.map(row => [row.id, row.cwd, row.title, row.titleSource, row.rollout ?? '']), [
    ['01a2699b-ae0d-7603-a4dd-5beaef55e1ff', '/home/user/project', 'Fake title', 'ai', '/home/user/.codex/sessions/2026/12/12/rollout-x.jsonl'],
    ['01a2699b-ae0d-7603-a4dd-5beaef55e200', '/home/user/project', 'first message', 'prompt', ''],
  ]);
  assert.equal(rows[1].updatedAt, new Date(1765528600000).toISOString());
  assert.deepEqual(parseCodexThreads(''), []);
  assert.equal(parseCodexThreads('none'), undefined);
});

test('codex panes: Lectern options, the title last (it may hold anything), Codex or its npm launcher alive', () => {
  const SEP = '|~lectern~|';
  const row = ['%3', '123', '/home/user/project', 'lectern-codex-abc', 'codex', '0', '0A2B0000-0000-4000-8000-000000000001', '01a2699b-ae0d-7603-a4dd-5beaef55e1ff',
    '/home/user/project', '120', '40', '0', '30', '1', '1', '200000', `⠋ a title ${SEP} with the separator`].join(SEP);
  const [pane] = parseCodexPanes(row);
  assert.deepEqual([pane.sessionId, pane.threadId, pane.bypass, pane.compactLimit, pane.title, codexAlive(pane)],
    ['0a2b0000-0000-4000-8000-000000000001', '01a2699b-ae0d-7603-a4dd-5beaef55e1ff', true, 200_000, `⠋ a title ${SEP} with the separator`, true]);
  const [plain] = parseCodexPanes(row.replace(`${SEP}200000${SEP}`, `${SEP}${SEP}`));
  assert.equal(plain.compactLimit, undefined);
  assert.equal(codexAlive({ ...pane, command: 'node' }), true);
  assert.equal(codexAlive({ ...pane, command: 'sh' }), false);
  assert.equal(codexAlive({ ...pane, dead: true }), false);
  // Lectern's launch: its own process, the status line it reads (the thread id right after the run state: a cut line keeps it), no tips over the box.
  assert.deepEqual(codexLaunchArgs(), ['--no-daemon', '-c', CODEX_STATUS_LINE, '-c', 'tui.show_tooltips=false']);
  assert.match(CODEX_STATUS_LINE, /"run-state","thread-id","context-used",.*"fast-mode"\]$/);
});

test('codex screen adapter: status, dialogs that ask as cards, the queue, settings readiness, the turn controls', () => {
  const read = (name: string, extra: Partial<CodexRead> = {}): CodexRead => ({ screen: parseCodexScreen(screen(name)), ...extra });
  const bound = (name: string, extra?: Partial<CodexRead>) => cliScreen({ kind: 'codex', read: read(name, extra) })!;
  assert.equal(bound('idle-empty').status(), 'idle');
  assert.equal(bound('busy-working').status(), 'working');
  assert.equal(bound('approval-exec').status(), 'waiting');
  assert.ok(bound('idle-empty').settingsReady() && bound('idle-empty').composerEmpty());
  assert.ok(!bound('busy-working').settingsReady() && !bound('slash-popup').settingsReady() && !bound('draft').settingsReady());
  const card = bound('approval-exec').dialog();
  assert.equal(card?.kind, undefined, "a tool's approval is a permission card");
  assert.ok(card?.options.some(option => option.label.startsWith('Yes, proceed')));
  assert.equal(bound('trust').dialog()?.kind, 'native-dialog');
  assert.equal(bound('model-panel-scrolled').dialog(), undefined, 'a list panel the user opened is not a card');
  assert.deepEqual(bound('busy-queued-three').queued().length, 3);
  assert.equal(bound('idle-bg-two').tasks(), 2);
  // Text in Codex's box keeps Lectern from sending; a prompt a rewind put back is that, not a draft of the user's.
  const draft = bound('draft');
  assert.equal(draft.turnControls(undefined, { running: false, canStop: false, queued: [] }).draftOccupied, true);
  const text = read('draft').screen.composer!.text;
  assert.deepEqual(draft.turnControls({ restoredDraft: text }, { running: false, canStop: false, queued: [] }).restoredDraft, text);
  assert.equal(bound('busy-working').turnControls(undefined, { running: true, canStop: true, queued: [] }).draftOccupied, false);
});

test('codex permission mode through the adapter: the status line Lectern starts Codex with, Plan mode from the hint row', () => {
  const mode = (name: string) => cliScreen({ kind: 'codex', read: { screen: parseCodexScreen(screen(name)) } })!.executionMode()?.mode;
  assert.deepEqual(['idle-empty', 'plan-mode', 'mode-full-access', 'mode-read-only', 'mode-approve-for-me'].map(mode), ['default', 'plan', 'bypassPermissions', 'readOnly', 'auto']);
  // Started with full access on a machine whose /etc/codex/requirements.toml leaves out danger-full-access (0.177.4, a
  // private mount namespace): Read Only and a warning in the footer. Its start tells it (bypassUnavailable: readOnly).
  assert.equal(mode('mode-requirements'), 'readOnly');
  assert.equal(codexExecutionMode(parseCodexScreen(screen('mode-requirements')).statusLine)?.mode, 'readOnly');
});

test('codex commands: a path is a prompt; a panel command is said where to type it (tests/codex-commands.test.ts has the rest)', () => {
  assert.deepEqual(codexCommandPolicy('hello'), { kind: 'text' });
  assert.deepEqual(codexCommandPolicy('/tmp/x is a path'), { kind: 'text' });
  const blocked = codexCommandPolicy('/permissions');
  assert.equal(blocked.kind, 'block');
  assert.match(blocked.kind === 'block' ? blocked.message : '', /\/permissions.*Codex CLI|Codex CLI.*\/permissions/);
});

test('codex pages and heads of a .zst sent compressed (no zstd on the target)', () => {
  const text = ['{"ordinal":0,"type":"session_meta","payload":{"id":"x"}}', '{"type":"event_msg","payload":{"type":"task_started"}}',
    '{"type":"event_msg","payload":{"type":"task_complete"}}', '{"type":"event_msg","payload":{"type":"task_started"}}', 'last'].join('\n') + '\n';
  const whole = Buffer.from(text), compressed = zstdCompressSync(whole);
  const page = decodeCodexOlder(Buffer.concat([Buffer.from(`zst 42 ${compressed.length}\n`), compressed]), whole.length, 64 * 1024);
  assert.deepEqual([page.changed, page.inode, page.start, page.data.equals(whole)], [false, '42', 0, true]);
  const head = decodeCodexHead(Buffer.concat([Buffer.from(`zst 42 ${compressed.length}\n/x/rollout.jsonl.zst\n`), compressed]));
  assert.deepEqual(head, { file: '/x/rollout.jsonl.zst', inode: '42', line: '{"ordinal":0,"type":"session_meta","payload":{"id":"x"}}' });
  assert.equal(decodeCodexHead(Buffer.from('missing\n')), undefined);
});
