import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { MessageDisplay } from '../src/core/message-display';
import { readRewind } from '../src/core/turn-controls';
import { checkpointPosition } from '../src/backend/native-turn-controls';
import { expandPastes } from '../src/shared/native-prompt';

// Claude Code's /rewind list after a chat with a bash-mode command (`!echo bang`), a collapsed long
// paste, a prompt absorbed while a tool ran, one queued behind a reply, a /btw side question and one
// forked into the chat, a custom slash command, a two-line prompt, a pasted tab, a pasted image path
// (scripts/cc-matrix/probe-rewind-list.mjs). Lectern counted the command's output as a row of its own
// and compared the paste by its <pasted_content> wrapper (2.1.332 on): "does not line up".
const fixture = (version: string) => {
  const dir = path.join(import.meta.dirname, 'fixtures', `rewind-list-${version}`);
  const jsonl = readFileSync(path.join(dir, 'session.jsonl'), 'utf8');
  const sessionId = jsonl.split('\n').map(line => line && JSON.parse(line)).find(record => record?.sessionId)!.sessionId;
  const display = new MessageDisplay(sessionId);
  display.ingestJsonl(jsonl, true);
  return { display, menu: readRewind(readFileSync(path.join(dir, 'native-list.txt'), 'utf8'))! };
};

for (const version of ['2.1.333', '2.1.300']) test(`Lectern's rewind list lines up with Claude Code ${version}'s`, () => {
  const { display, menu } = fixture(version);
  const prompts = display.rewindPoints()!.map(point => point.text);
  // The whole list is verified; the focus is on "(current)", below the last prompt.
  assert.equal(checkpointPosition(menu, { index: 0, prompts }), prompts.length);
  assert.deepEqual(prompts.filter(text => text.startsWith('! ')), ['! echo bang']);
  const paste = prompts.find(text => text.startsWith('pasted line 1'))!;
  assert.match(paste, /^pasted line 1\npasted line 2\n[\s\S]*pasted line 30 ccm:rw6$/u);
  for (const text of [...prompts, ...display.getMessages().filter(message => message.role === 'user').map(message => message.text)])
    assert.doesNotMatch(text, /<bash-(?:input|stdout|stderr)>|<pasted_content/u);
});

test('a collapsed paste is the prompt with the pasted lines in place of the placeholder', () => {
  const wrapped = (id: string, body: string) => `\n\n<pasted_content id="${id}">\n${body}\n</pasted_content id="${id}">\n\n`;
  assert.equal(expandPastes(`${wrapped('a1', 'one\ntwo')} tail`), 'one\ntwo tail');
  assert.equal(expandPastes(`Look:${wrapped('b2', 'x')}and${wrapped('c3', 'y\nz')}`), 'Look:xandy\nz');
  assert.equal(expandPastes(wrapped('d4', 'only')), 'only');
  // Not Claude Code's form (ids differ, no newline inside): left as written.
  const typed = '<pasted_content id="a">\nx\n</pasted_content id="b">';
  assert.equal(expandPastes(typed), typed);
  assert.equal(expandPastes('<pasted_content id="a">x</pasted_content id="a">'), '<pasted_content id="a">x</pasted_content id="a">');
});

test('bash-mode records are recognised only without a prompt origin; typed tags stay a prompt', () => {
  const row = (data: object) => JSON.stringify({ sessionId: 'S', ...data }) + '\n';
  const display = new MessageDisplay('S');
  display.ingestJsonl(row({ type: 'user', uuid: 'a', parentUuid: null, message: { content: 'first' }, origin: { kind: 'human' }, promptSource: 'typed' })
    + row({ type: 'assistant', uuid: 'b', parentUuid: 'a', message: { id: 'm1', content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' } })
    + row({ type: 'user', uuid: 'c', parentUuid: 'b', message: { content: '<bash-input>ls</bash-input>' } })
    + row({ type: 'user', uuid: 'd', parentUuid: 'c', message: { content: '<bash-stdout>a.txt</bash-stdout><bash-stderr></bash-stderr>' } })
    + row({ type: 'user', uuid: 'e', parentUuid: 'd', message: { content: '<bash-input>typed</bash-input>' }, origin: { kind: 'human' }, promptSource: 'typed' }));
  assert.deepEqual(display.rewindPoints()?.map(point => point.text), ['first', '! ls', '<bash-input>typed</bash-input>']);
});

// Stopped before any output (the stop button, or Esc in the terminal): Claude Code takes the prompt back into
// its box and off its /rewind list, but its record stays in the transcript and nothing marks it
// (probe-rewind-interrupt.mjs). Lectern counted it, so a rewind right after the stop, or after the chat was
// read again from its start, did "not line up".
for (const version of ['2.1.333', '2.1.300']) test(`a prompt taken back by a stop leaves Claude Code ${version}'s list, and the rest still lines up`, () => {
  const dir = path.join(import.meta.dirname, 'fixtures', `rewind-list-${version}`);
  const jsonl = readFileSync(path.join(dir, 'early-stop.jsonl'), 'utf8');
  const display = new MessageDisplay(jsonl.split('\n').map(line => line && JSON.parse(line)).find(record => record?.sessionId)!.sessionId);
  display.ingestJsonl(jsonl, true);
  const menu = readRewind(readFileSync(path.join(dir, 'early-stop-list.txt'), 'utf8'))!;
  const prompts = display.rewindPoints()!.map(point => point.text);
  assert.equal(prompts.at(-1), 'Stop before output ccm:ri6');
  assert.equal(display.rewindTipUnanswered(), true);
  assert.throws(() => checkpointPosition(menu, { index: 0, prompts }), /无法精确对齐|does not line up/u);
  assert.equal(checkpointPosition(menu, { index: 0, prompts, withdrawable: true }), prompts.length - 1);
  assert.throws(() => checkpointPosition(menu, { index: prompts.length - 1, prompts, withdrawable: true }), /放回输入框|back into its input box/u);
});

test('a withdrawable last prompt still counts when the native list shows it; other rows never get the leeway', () => {
  const menu = (labels: string[]) => ({ stage: 'checkpoint', rows: [...labels, '(current)'].map(label => ({ label })), focused: labels.length, signature: labels.join('|') }) as never;
  const prompts = ['one', 'two', 'three'];
  assert.equal(checkpointPosition(menu(prompts), { index: 1, prompts, withdrawable: true }), 3);
  assert.equal(checkpointPosition(menu(['one', 'two']), { index: 1, prompts, withdrawable: true }), 2);
  for (const labels of [['one', 'three'], ['two', 'three'], ['one'], ['one', 'two', 'three', 'four']])
    assert.throws(() => checkpointPosition(menu(labels), { index: 0, prompts, withdrawable: true }), /无法精确对齐|does not line up/u, labels.join());
  // Answered prompts are never withdrawable: the fixture chats end with a reply.
  const { display } = fixture('2.1.333');
  assert.equal(display.rewindTipUnanswered(), false);
});

// Before 2.1.333 a prompt queued behind a running tool, then sent once the user stopped the tool, was saved
// off the branch: its parent the tool call, written before the tool's result, while its reply chains from the
// interruption. Claude Code's conversation and /rewind list have it before that reply; Lectern dropped it.
for (const version of ['2.1.332', '2.1.300']) test(`a prompt queued behind a stopped tool stays in the chat and the list on ${version}`, () => {
  const dir = path.join(import.meta.dirname, 'fixtures', `rewind-list-${version}`);
  const jsonl = readFileSync(path.join(dir, 'queued-stop.jsonl'), 'utf8');
  const display = new MessageDisplay(jsonl.split('\n').map(line => line && JSON.parse(line)).find(record => record?.sessionId)!.sessionId);
  display.ingestJsonl(jsonl, true);
  const menu = readRewind(readFileSync(path.join(dir, 'queued-stop-list.txt'), 'utf8'))!;
  const prompts = display.rewindPoints()!.map(point => point.text);
  assert.equal(checkpointPosition(menu, { index: 0, prompts }), prompts.length);
  assert.deepEqual(prompts.slice(-3), ['Tool with queue ccm:ri8', 'Queued then stopped ccm:ri9', 'Last ccm:ri10']);
  const chat = display.getMessages().slice(-6).map(message => `${message.role}:${message.text}`);
  assert.deepEqual(chat, ['user:Tool with queue ccm:ri8', 'assistant:', 'user:Queued then stopped ccm:ri9', 'assistant:Reply 9.', 'user:Last ccm:ri10', 'assistant:Reply 10.']);
});

test('a prompt saved after the tool result, or under a reply without tools, is not moved into the branch', () => {
  const row = (data: object) => JSON.stringify({ sessionId: 'S', ...data }) + '\n';
  const prompt = (uuid: string, parent: string | null, text: string) => row({ type: 'user', uuid, parentUuid: parent, message: { content: text }, origin: { kind: 'human' }, promptSource: 'typed' });
  const reply = (uuid: string, parent: string, content: object[]) => row({ type: 'assistant', uuid, parentUuid: parent, message: { id: uuid, content, stop_reason: 'end_turn' } });
  const display = new MessageDisplay('S');
  display.ingestJsonl(prompt('a', null, 'first')
    + reply('b', 'a', [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }])
    + row({ type: 'user', uuid: 'c', parentUuid: 'b', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } })
    + reply('d', 'c', [{ type: 'text', text: 'done' }])
    // An abandoned branch written later (a rewind, a fork): not grafted.
    + prompt('e', 'b', 'abandoned after the result')
    + prompt('f', 'd', 'second') + reply('g', 'f', [{ type: 'text', text: 'ok' }]));
  assert.deepEqual(display.rewindPoints()?.map(point => point.text), ['first', 'second']);
});
