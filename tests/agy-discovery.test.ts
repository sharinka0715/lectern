import test from 'node:test';
import assert from 'node:assert/strict';
import { agyAlive, agyTranscriptPath, parseAgyConversations, parseAgyPanes } from '../src/agy/discovery';

test('agy discovery: the summaries index rows, their folders and times', () => {
  const rows = parseAgyConversations(JSON.stringify([
    { conversation_id: '79B8729E-F219-4232-A8E5-A19147B248C5', title: 'Fake title', preview: 'p', step_count: 20, last_modified_time: '2026-12-08 14:13:46.131794768+00:00',
      workspace_uris: '["file:///home/user/my%20project"]', status: 'CASCADE_RUN_STATUS_IDLE' },
    { conversation_id: 'not-an-id', title: 'x' },
  ]))!;
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].id, rows[0].title, rows[0].steps, rows[0].updatedAt, rows[0].folders],
    ['79b8729e-f219-4232-a8e5-a19147b248c5', 'Fake title', 20, '2026-12-08T14:13:46.131Z', ['/home/user/my project']]);
  // sqlite3 prints nothing for no rows; neither sqlite3 nor python3: no index at all.
  assert.deepEqual(parseAgyConversations(''), []);
  assert.equal(parseAgyConversations('none'), undefined);
  assert.equal(parseAgyConversations('garbage'), undefined);
});

test('agy discovery: Lectern\'s agy panes with their session, conversation and folder', () => {
  const sep = '|~lectern~|';
  const line = (fields: string[]) => fields.join(sep);
  const panes = parseAgyPanes([
    line(['%3', '4242', '/home/user/project', 'lectern-agy-67a3835f-1a2b3c', 'agy', '0', '67a3835f-baf3-4fa8-ab29-e8ca28e36a38', '', '/home/user/project', '120', '40', '2', '8', '1']),
    line(['%4', '4343', '/home/user/project', 'lectern-agy-79b8729e-4d5e6f', 'sh', '1', '79b8729e-f219-4232-a8e5-a19147b248c5', '79b8729e-f219-4232-a8e5-a19147b248c5', '', '120', '40', '0', '0', '0']),
    'not a pane',
  ].join('\n'));
  assert.equal(panes.length, 2);
  assert.equal(panes[0].sessionId, '67a3835f-baf3-4fa8-ab29-e8ca28e36a38');
  assert.equal(panes[0].conversationId, undefined);
  assert.equal(agyAlive(panes[0]), true);
  assert.equal(agyAlive(panes[1]), false);
  assert.equal(panes[1].conversationId, '79b8729e-f219-4232-a8e5-a19147b248c5');
  // A pane from before the launch options: nothing known about how it started.
  assert.deepEqual(panes[0].launch, { bypass: false, gateway: false });
  // Started through a gateway with a model, an effort and full access (the options tmux fills in after the fourteen).
  const [launched] = parseAgyPanes(line(['%5', '4444', '/p', 'lectern-agy-1', 'agy', '0', '67a3835f-baf3-4fa8-ab29-e8ca28e36a38', '', '/p', '120', '40', '0', '0', '1',
    'gemini-4-carbon', 'high', '1', '1']));
  assert.deepEqual(launched.launch, { model: 'gemini-4-carbon', effort: 'high', bypass: true, gateway: true });
  // Anything else in those options is ignored, never passed on.
  const [odd] = parseAgyPanes(line(['%6', '4545', '/p', 'lectern-agy-2', 'agy', '0', '', '', '/p', '120', '40', '0', '0', '1', '--model', 'turbo', 'yes', '']));
  assert.deepEqual(odd.launch, { bypass: false, gateway: false });
  assert.match(agyTranscriptPath('79b8729e-f219-4232-a8e5-a19147b248c5'), /brain\/79b8729e-f219-4232-a8e5-a19147b248c5\/\.system_generated\/logs\/transcript\.jsonl$/);
  assert.throws(() => agyTranscriptPath('../../etc'));
});

test('agy discovery: reply progress for unread markers, read on the target past the last seen position', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, mkdirSync, copyFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { agyReplyProgressScript, parseAgyReplyProgress } = await import('../src/agy/discovery');
  const home = mkdtempSync(join(tmpdir(), 'lectern-agy-progress-'));
  const id = '0087414f-ed60-49bc-b0cd-ac7516585eea';
  try {
    const dir = join(home, '.gemini/antigravity-cli/brain', id, '.system_generated/logs');
    mkdirSync(dir, { recursive: true });
    const source = new URL('./fixtures/agy/goal.transcript.jsonl', import.meta.url);
    copyFileSync(source, join(dir, 'transcript.jsonl'));
    const lines = readFileSync(source, 'utf8').split('\n').filter(Boolean);
    const ends: number[] = [];
    lines.reduce((offset, line) => { ends.push(offset + Buffer.byteLength(line) + 1); return offset + Buffer.byteLength(line) + 1; }, 0);
    const size = ends.at(-1)!;
    const run = (entries: { conversation: string; after?: number }[]) =>
      parseAgyReplyProgress(execFileSync('sh', ['-c', agyReplyProgressScript(entries)], { env: { ...process.env, HOME: home }, encoding: 'utf8' }));
    // The newest finished reply: the last done PLANNER_RESPONSE line without tool calls.
    const lastDone = lines.map((line, i) => ({ step: JSON.parse(line), end: ends[i] }))
      .filter(({ step }) => step.type === 'PLANNER_RESPONSE' && step.status === 'DONE' && !step.tool_calls).at(-1)!.end;
    const read = run([{ conversation: id, after: ends[5] }]).get(id)!;
    assert.equal(read.size, size);
    assert.match(read.inode, /^\d+$/);
    assert.equal(read.completedThrough, lastDone);
    // From the middle of a line: that line is skipped, the rest still counts.
    assert.equal(run([{ conversation: id, after: ends[5] + 7 }]).get(id)!.completedThrough, lastDone);
    // Nothing new since, no position yet, or no transcript.
    assert.equal(run([{ conversation: id, after: size }]).get(id)!.completedThrough, undefined);
    assert.equal(run([{ conversation: id }]).get(id)!.completedThrough, undefined);
    assert.equal(run([{ conversation: '11111111-2222-4333-8444-555555555555', after: 0 }]).size, 0);
    // A stopped reply is not a finished one: with only it past the position, nothing is new.
    const canceled = lines.findIndex(line => JSON.parse(line).status === 'CANCELED');
    const only = join(home, 'only-canceled');
    mkdirSync(join(home, '.gemini/antigravity-cli/brain/22222222-2222-4333-8444-555555555555/.system_generated/logs'), { recursive: true });
    execFileSync('sh', ['-c', `head -n ${canceled + 1} "$1" > "$2"`, 'sh', join(dir, 'transcript.jsonl'), only]);
    copyFileSync(only, join(home, '.gemini/antigravity-cli/brain/22222222-2222-4333-8444-555555555555/.system_generated/logs/transcript.jsonl'));
    assert.equal(run([{ conversation: '22222222-2222-4333-8444-555555555555', after: ends[canceled - 1] }]).get('22222222-2222-4333-8444-555555555555')!.completedThrough, undefined);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
