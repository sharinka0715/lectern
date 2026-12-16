// Antigravity CLI's schedule tool (a one-shot timer, a cron) and a long command's reminder, from real agy 1.5.29
// transcripts (sandbox, fake gateway): Lectern's Schedule card, schedule activities that end when agy says so, and
// each firing as a notice in the chat.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MessageDisplay } from '../src/core/message-display';
import { SessionActivityStore } from '../src/core/session-activity';
import { translateLines, type TranscriptLine } from '../src/agy/transcript';
import { scheduleRule } from '../src/shared/activity';
import { setLocale } from '../src/shared/i18n';

function fileLines(name: string, extra: string[] = []): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  let offset = 0;
  for (const text of [...readFileSync(new URL(`./fixtures/agy/${name}`, import.meta.url), 'utf8').split('\n').filter(Boolean), ...extra]) {
    lines.push({ text, offset });
    offset += Buffer.byteLength(text) + 1;
  }
  return lines;
}
const jsonl = (records: object[]) => records.map(record => JSON.stringify(record)).join('\n') + '\n';
function read(name: string, id: string, count?: number, extra: string[] = []) {
  const records = translateLines(fileLines(name, extra).slice(0, count), { conversation: id, cwd: '/home/user/project' });
  const store = new SessionActivityStore(id);
  store.ingest(records);
  const display = new MessageDisplay(id);
  display.ingestJsonl(jsonl(records), true, false);
  const messages = display.getMessages();
  return { store, activity: store.snapshot(true), messages, notices: messages.flatMap(message => message.taskNotifications ?? []).map(notice => notice.text),
    tools: messages.flatMap(message => message.tools) };
}
const SCHEDULE = '240e3a3c-b8aa-4376-8fe7-98bb21d1bb9e';
const fields = (item: { kind: string; title: string; status: string; taskId?: string; schedule?: object }) => [item.kind, item.title, item.status, item.taskId, item.schedule];

test('agy schedule: a timer and a cron are schedule activities, each firing a notice, ended as agy ends them', () => {
  const { store, activity, notices, tools } = read('schedule.transcript.jsonl', SCHEDULE);
  assert.deepEqual(tools.filter(tool => tool.name === 'Schedule').map(tool => JSON.parse(tool.input)), [
    { prompt: 'TIMERFIRED check the job', delay_seconds: 5 }, { prompt: 'CRONTICK poll status', cron: '* * * * *', max_runs: 2 }]);
  // The timer ends as it fires; the cron runs twice, then agy says it completed.
  assert.deepEqual(activity.map(fields), [
    ['schedule', 'CRONTICK poll status', 'completed', 'task-8', { cron: '* * * * *', maxRuns: 2, runs: 2 }],
    ['schedule', 'TIMERFIRED check the job', 'completed', 'task-2', { delaySeconds: 5, runs: 1 }]]);
  assert.deepEqual(notices, ['Scheduled prompt fired: TIMERFIRED check the job', 'Scheduled prompt fired (run 1): CRONTICK poll status',
    'Scheduled prompt fired (run 2): CRONTICK poll status', 'Scheduled prompt finished after 2 runs']);
  // Its output lists the firings.
  assert.equal(store.transcriptOutput(activity[0].id), 'CRONTICK poll status (run 1)\nCRONTICK poll status (run 2)\n');
  assert.equal(store.transcriptOutput(activity[1].id), 'TIMERFIRED check the job\n');
});

test('agy schedule: running until it fires, a cron between firings, and a cancelled one', () => {
  // Read up to the timer's answer: it waits in the background.
  assert.deepEqual(read('schedule.transcript.jsonl', SCHEDULE, 4).activity.map(item => [item.kind, item.status, item.background]), [['schedule', 'running', true]]);
  // After the cron's first firing.
  const cron = read('schedule.transcript.jsonl', SCHEDULE, 12).activity.find(item => item.taskId === 'task-8')!;
  assert.deepEqual([cron.status, cron.schedule?.runs], ['running', 1]);
  // Cancelled (manage_task kill): agy's usual end of a background task, named as a schedule.
  const cancel = JSON.stringify({ step_index: 12, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-11T13:52:00Z',
    content: `The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-11T13:52:00Z sender=${SCHEDULE}/task-8 priority=MESSAGE_PRIORITY_HIGH content=Task id "${SCHEDULE}/task-8" was canceled with result:\nDuration: 81s\n</SYSTEM_MESSAGE>` });
  // Its first 12 lines (up to the first firing), then the cancellation.
  const lines = fileLines('schedule.transcript.jsonl').slice(0, 12).map(line => line.text);
  const records = translateLines([...lines, cancel].map((text, index, all) => ({ text, offset: all.slice(0, index).reduce((sum, item) => sum + Buffer.byteLength(item) + 1, 0) })),
    { conversation: SCHEDULE, cwd: '/home/user/project' });
  const store = new SessionActivityStore(SCHEDULE);
  store.ingest(records);
  assert.equal(store.snapshot(true).find(item => item.taskId === 'task-8')?.status, 'stopped');
  const display = new MessageDisplay(SCHEDULE);
  display.ingestJsonl(jsonl(records), true, false);
  assert.deepEqual(display.getMessages().flatMap(message => message.taskNotifications ?? []).map(notice => notice.text).slice(-1), ['Scheduled prompt "CRONTICK poll status" was stopped']);
});

test('agy schedule: a long command\'s reminder is a notice; the command runs on until it finishes', () => {
  const id = 'd9f45f1e-412e-4e7e-a29f-08df7a09188d';
  assert.deepEqual(read('still-running.transcript.jsonl', id, 6).activity.map(item => [item.kind, item.status]), [['shell', 'running']]);
  const { activity, notices } = read('still-running.transcript.jsonl', id);
  assert.deepEqual(activity.map(item => [item.kind, item.title, item.status]), [['shell', 'Sleeper', 'completed']]);
  assert.deepEqual(notices, ['Background command "Sleeper" is still running after 3s', 'Background command "Sleeper" completed (exit code 0)']);
});

test('agy schedule: the rule in words', () => {
  setLocale('zh-CN');
  assert.equal(scheduleRule({ delaySeconds: 5, runs: 1 }), '5 秒后触发一次');
  assert.equal(scheduleRule({ delaySeconds: 600 }), '10 分钟后触发一次');
  assert.equal(scheduleRule({ cron: '*/5 * * * *', maxRuns: 3, runs: 2, daemon: true }), '按 */5 * * * * 重复 · 最多 3 次 · 任务结束后继续 · 已触发 2 次');
  assert.equal(scheduleRule({ cron: '0 9 * * *', runs: 2 }, false), '按 0 9 * * * 重复');
  setLocale('en');
  try { assert.equal(scheduleRule({ cron: '0 * * * *', maxRuns: 1, runs: 1 }), 'repeats on 0 * * * * · at most once · fired once'); }
  finally { setLocale('zh-CN'); }
});

test('agy schedule: TimerCondition timers cancel silently on matching system messages, never on user input or self', () => {
  const id = '44444444-b8aa-4376-8fe7-98bb21d1bb9e';
  const step = (step_index: number, type: string, created_at: string, rest: Record<string, unknown>) =>
    JSON.stringify({ step_index, type, status: 'DONE', created_at, ...rest });
  const lines = [
    step(1, 'PLANNER_RESPONSE', '2026-12-16T10:00:00Z', { content: 'Start timers', tool_calls: [
      { name: 'schedule', args: { DurationSeconds: 600, TimerCondition: 'any', Prompt: 'wait any' } },
      { name: 'schedule', args: { DurationSeconds: 600, TimerCondition: `${id}/task-2`, Prompt: 'wait task2' } },
      { name: 'schedule', args: { DurationSeconds: 600, TimerCondition: `${id}/task-99`, Prompt: 'wait task99' } },
      { name: 'schedule', args: { DurationSeconds: 600, TimerCondition: 'never', Prompt: 'wait never' } },
    ] }),
    step(2, 'GENERIC', '2026-12-16T10:00:00Z', { content: `Tool is running as a background task with task id: ${id}/task-20` }),
    step(3, 'GENERIC', '2026-12-16T10:00:00Z', { content: `Tool is running as a background task with task id: ${id}/task-21` }),
    step(4, 'GENERIC', '2026-12-16T10:00:00Z', { content: `Tool is running as a background task with task id: ${id}/task-22` }),
    step(5, 'GENERIC', '2026-12-16T10:00:00Z', { content: `Tool is running as a background task with task id: ${id}/task-23` }),
    // A user message never cancels TimerCondition timers.
    step(6, 'USER_INPUT', '2026-12-16T10:00:05Z', { source: 'USER_EXPLICIT', content: '<USER_REQUEST>\nping\n</USER_REQUEST>' }),
  ];
  const toLines = (raw: string[]) => raw.map((text, index, all) => ({ text, offset: all.slice(0, index).reduce((sum, item) => sum + Buffer.byteLength(item) + 1, 0) }));
  const store = new SessionActivityStore(id);
  store.ingest(translateLines(toLines(lines), { conversation: id, cwd: '/p' }));
  assert.deepEqual(store.snapshot(true).map(item => [item.taskId, item.status]),
    [['task-23', 'running'], ['task-22', 'running'], ['task-21', 'running'], ['task-20', 'running']]);
  // System message from task-2 (even though task-2 was started on an unloaded earlier page): cancels 'any' and 'task-2' only.
  const msgTask2 = step(7, 'SYSTEM_MESSAGE', '2026-12-16T10:00:10Z', { source: 'SYSTEM', content:
    `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-16T10:00:10Z sender=${id}/task-2 priority=MESSAGE_PRIORITY_HIGH content=Task id "${id}/task-2" finished with result:\nCommand exited with code 0.\n</SYSTEM_MESSAGE>` });
  // task-22 itself firing completes as 'completed' (never cancelled by self); a generic system message cancels a fresh 'any' timer.
  const msgSelf = step(8, 'SYSTEM_MESSAGE', '2026-12-16T10:00:20Z', { source: 'SYSTEM', content:
    `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-16T10:00:20Z sender=${id}/task-22 priority=MESSAGE_PRIORITY_HIGH content=wait task99\n</SYSTEM_MESSAGE>` });
  const store2 = new SessionActivityStore(id);
  store2.ingest(translateLines(toLines([...lines, msgTask2, msgSelf]), { conversation: id, cwd: '/p' }));
  const byId = new Map(store2.snapshot(true).map(item => [item.taskId, item.status]));
  assert.deepEqual([byId.get('task-20'), byId.get('task-21'), byId.get('task-22'), byId.get('task-23')], ['stopped', 'stopped', 'completed', 'running']);
});

test('agy schedule: one-shot timer completes on firing even without <status>, and DB end samples survive retainSamples', () => {
  const id = '55555555-b8aa-4376-8fe7-98bb21d1bb9e';
  const store = new SessionActivityStore(id);
  const records = [
    { type: 'assistant', sessionId: id, timestamp: '2026-12-16T10:00:00Z', message: { content: [
      { type: 'tool_use', id: 's1', name: 'Schedule', input: { prompt: 'once', delay_seconds: 60 } },
      { type: 'tool_use', id: 's2', name: 'Schedule', input: { prompt: 'cron', cron: '*/5 * * * *' } },
      { type: 'tool_use', id: 's3', name: 'Schedule', input: { prompt: 'db-stopped', delay_seconds: 600 } },
    ] } },
    { type: 'user', sessionId: id, timestamp: '2026-12-16T10:00:00Z', toolUseResult: { backgroundTaskId: 'task-10' }, message: { content: [{ type: 'tool_result', tool_use_id: 's1', content: 'ok' }] } },
    { type: 'user', sessionId: id, timestamp: '2026-12-16T10:00:00Z', toolUseResult: { backgroundTaskId: 'task-11' }, message: { content: [{ type: 'tool_result', tool_use_id: 's2', content: 'ok' }] } },
    { type: 'user', sessionId: id, timestamp: '2026-12-16T10:00:00Z', toolUseResult: { backgroundTaskId: 'task-12' }, message: { content: [{ type: 'tool_result', tool_use_id: 's3', content: 'ok' }] } },
    // Firing notices translated without topology.schedules (no <status> tag): one-shot still completes, cron stays running.
    { type: 'user', sessionId: id, timestamp: '2026-12-16T10:01:00Z', origin: { kind: 'task-notification' }, message: { content:
      '<task-notification>\n<task-id>task-10</task-id>\n<event>once</event>\n<summary>Scheduled prompt fired: once</summary>\n</task-notification>' } },
    { type: 'user', sessionId: id, timestamp: '2026-12-16T10:05:00Z', origin: { kind: 'task-notification' }, message: { content:
      '<task-notification>\n<task-id>task-11</task-id>\n<event>cron (run 1)</event>\n<summary>Scheduled prompt fired (run 1): cron</summary>\n</task-notification>' } },
  ];
  store.ingest(records);
  const byId = (s: SessionActivityStore) => new Map(s.snapshot(true).map(item => [item.taskId, item]));
  assert.deepEqual([byId(store).get('task-10')?.status, byId(store).get('task-10')?.schedule?.runs], ['completed', 1]);
  assert.deepEqual([byId(store).get('task-11')?.status, byId(store).get('task-11')?.schedule?.runs], ['running', 1]);
  assert.equal(byId(store).get('task-12')?.status, 'running');
  // Out-of-band DB sample ends task-12 and survives history prepend (retainSamples).
  store.samples([{ taskId: 'task-12', stamp: '', tail: '', clipped: false, status: 'stopped', endedAt: '2026-12-16T10:02:00.500Z', summary: 'Wait cancelled.' }]);
  assert.equal(byId(store).get('task-12')?.status, 'stopped');
  assert.equal(byId(store).get('task-12')?.summary, 'Wait cancelled.');
  const rebuilt = new SessionActivityStore(id);
  rebuilt.ingest(records);
  rebuilt.retainSamples(store);
  assert.equal(byId(rebuilt).get('task-12')?.status, 'stopped');
  assert.equal(byId(rebuilt).get('task-12')?.summary, 'Wait cancelled.');
});
