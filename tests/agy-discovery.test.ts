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
  assert.match(agyTranscriptPath('79b8729e-f219-4232-a8e5-a19147b248c5'), /brain\/79b8729e-f219-4232-a8e5-a19147b248c5\/\.system_generated\/logs\/transcript\.jsonl$/);
  assert.throws(() => agyTranscriptPath('../../etc'));
});
