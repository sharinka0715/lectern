import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MessageDisplay } from '../src/core/message-display';
import { mergeSubagents } from '../src/core/subagent-status';
import { translateLines, agyMessage, type TranscriptLine } from '../src/agy/transcript';
import { parseAgySubagents, agySubagentsScript } from '../src/agy/discovery';
import { subagentFile } from '../src/agy/backend';

// Recorded with agy 1.5.26 and the fake gateway: "SUBAGENT go" launches a subagent that answers and goes idle;
// "KILLJOB" launches a slow one that "STOPKIDS" kills (manage_subagents kill_all); "MSGJOB" messages the killed
// one (an error), then, after "SUBAGENT third", wakes the idle third one with send_message.
const main = '70100064-37e5-4336-8f0b-c8eba51937b1';
const done = '96a63a3f-5d5b-4881-a41e-69937d448f45', killed = 'b022c330-d8ea-4752-bcc3-39d249ae3ab0', woken = '449fcdf7-2861-4195-b864-2220a1fa047a';
const session = '11111111-2222-4333-8444-555555555555';
function fileLines(name: string): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  let offset = 0;
  for (const text of readFileSync(new URL(`./fixtures/agy/${name}`, import.meta.url), 'utf8').split('\n')) {
    if (text) lines.push({ text, offset });
    offset += Buffer.byteLength(text) + 1;
  }
  return lines;
}
const jsonl = (records: object[]) => records.map(record => JSON.stringify(record)).join('\n') + '\n';
const rows = () => parseAgySubagents(readFileSync(new URL('./fixtures/agy/subagents.rows.json', import.meta.url), 'utf8'))!;

function mainDisplay() {
  const display = new MessageDisplay(session);
  display.ingestJsonl(jsonl(translateLines(fileLines('subagents.transcript.jsonl'), { conversation: main, cwd: '/home/user/project', sessionId: session })), true, false);
  return display;
}

test('agy subagents: invoke_subagent is a background Agent bound to the subagent conversation', () => {
  const agents = mainDisplay().activity.snapshot(true).filter(item => item.kind === 'agent');
  const byTask = new Map(agents.map(item => [item.taskId, item]));
  assert.deepEqual([...byTask.keys()].sort(), [done, killed, woken].sort());
  assert.equal(byTask.get(done)!.title, 'Greeting Helper');
  assert.equal(byTask.get(done)!.agentType, 'self');
  assert.equal(byTask.get(done)!.prompt, 'CHILDJOB say hi');
  assert.equal(byTask.get(done)!.background, true);
  // "has gone idle" ends it with the subagent's last response.
  assert.equal(byTask.get(done)!.status, 'completed');
  assert.match(byTask.get(done)!.summary ?? '', /Hi from the subagent\./);
  // Killed: agy writes no message about it, so the transcript alone still has it running.
  assert.equal(byTask.get(killed)!.status, 'running');
  // Woken by send_message after it went idle, and idle again.
  assert.equal(byTask.get(woken)!.status, 'completed');
  assert.ok(byTask.get(woken)!.resumedAt, 'the message resumed it');
});

test('agy subagents: the going-idle message shows as a notification, not a prompt', () => {
  const messages = mainDisplay().getMessages();
  const prompts = messages.filter(m => m.role === 'user').map(m => m.text);
  assert.deepEqual(prompts, ['SUBAGENT go', 'KILLJOB now', 'STOPKIDS now', 'MSGJOB now', 'SUBAGENT third', 'MSGJOB again']);
  const notices = messages.flatMap(m => m.taskNotifications ?? []).map(notice => notice.text);
  assert.equal(notices.length, 3);
  assert.match(notices[0], new RegExp(`Subagent ${done} has gone idle\\.\\n\\nHi from the subagent\\.`));
});

test('agy subagents: the index rows give every subagent its state; a killed one is stopped', () => {
  const listed = rows();
  assert.deepEqual(listed.map(row => [row.id, row.killed, row.status]), [
    [woken, false, 'CASCADE_RUN_STATUS_IDLE'], [killed, true, 'CASCADE_RUN_STATUS_IDLE'], [done, true, 'CASCADE_RUN_STATUS_IDLE']]);
  const merged = mergeSubagents(mainDisplay().activity.snapshot(true), listed.map(subagentFile), { live: 'alive' });
  const state = new Map(merged.filter(item => item.kind === 'agent').map(item => [item.taskId, item.status]));
  // Killed after it had already finished: it stays completed. Killed while running: stopped.
  assert.deepEqual(Object.fromEntries(state), { [done]: 'completed', [killed]: 'stopped', [woken]: 'completed' });
  const running = subagentFile({ ...listed[0], status: 'CASCADE_RUN_STATUS_RUNNING' });
  assert.equal(running.finished, false);
  assert.equal(mergeSubagents([], [running], { live: 'alive' })[0].status, 'running');
  assert.equal(mergeSubagents([], [running], { live: 'gone' })[0].status, 'interrupted');
});

test('agy subagents: the query names only the parent conversation; rows without sqlite are unknown', () => {
  assert.ok(agySubagentsScript(main).includes(`parent_conversation_id = '"'"'${main}'"'"'`));
  assert.throws(() => agySubagentsScript("x' or 1=1 --"));
  assert.equal(parseAgySubagents('none'), undefined);
  assert.deepEqual(parseAgySubagents(''), []);
});

function subagentMessages(name: string, agentId: string) {
  const display = new MessageDisplay(session, agentId);
  display.ingestJsonl(jsonl(translateLines(fileLines(name), { conversation: agentId, cwd: '/home/user/project', sessionId: session, agentId })), true, false);
  return display.getMessages();
}

test('agy subagents: a subagent conversation reads as its own chat, launched and woken by messages', () => {
  const first = subagentMessages('subagent-done.transcript.jsonl', done);
  assert.deepEqual(first.map(m => [m.role, m.text]), [['user', 'CHILDJOB say hi'], ['assistant', 'Hi from the subagent.']]);
  const again = subagentMessages('subagent-woken.transcript.jsonl', woken).filter(m => m.role === 'user');
  assert.deepEqual(again.map(m => m.text), ['CHILDJOB say hi', 'FOLLOWUP please']);
  const stopped = subagentMessages('subagent-killed.transcript.jsonl', killed);
  assert.equal(stopped[0].text, 'DRAGCHILD work');
  assert.equal(stopped.find(m => m.role === 'assistant')?.interrupted, true);
});

test('agy subagents: message envelope', () => {
  const text = 'The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-08T18:04:57Z sender=system priority=MESSAGE_PRIORITY_HIGH content=line one\nline two\n</SYSTEM_MESSAGE>';
  assert.deepEqual(agyMessage(text), { at: '2026-12-08T18:04:57Z', sender: 'system', text: 'line one\nline two' });
  assert.equal(agyMessage('<SYSTEM_MESSAGE>\nStop hook blocked termination\n</SYSTEM_MESSAGE>'), undefined);
});
