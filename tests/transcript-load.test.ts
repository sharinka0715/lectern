// What the conversation area shows while a conversation is opened: a spinner while its first read is under way, the
// error with 「重试」 once it failed, nothing once something of it shows (transcript-load.ts, TranscriptLoad.tsx).
import test from 'node:test';
import assert from 'node:assert/strict';
import { LOAD_SPINNER_DELAY_MS, transcriptLoad, type TranscriptLoadInput } from '../src/renderer/transcript-load';

const disconnected = 'SSH 已断开。';
const load = (input: Partial<TranscriptLoadInput>) => transcriptLoad({ sessionId: 's', shown: false, disconnected, ...input });

test('a conversation being opened loads until its first read is in, then shows its messages', () => {
  // Opened: no snapshot yet (watchSession pending), or the pane's placeholder that keeps a goal.
  assert.deepEqual(load({}), { state: 'loading' });
  assert.deepEqual(load({ snapshot: { status: 'connecting' } }), { state: 'loading' });
  // The read is in: its messages show, or (none: a pane that has written nothing yet) the welcome as before.
  assert.equal(load({ shown: true, snapshot: { status: 'idle' } }), undefined);
  assert.equal(load({ snapshot: { status: 'idle' } }), undefined);
  assert.equal(load({ snapshot: { status: 'working' } }), undefined);
  // Its first part already shows while the rest is read (a live chunk with more to come): no spinner over it.
  assert.equal(load({ shown: true, snapshot: { status: 'connecting' } }), undefined);
  // A new chat or a folder: the welcome.
  assert.equal(load({ sessionId: '' }), undefined);
  assert.equal(load({ sessionId: '', snapshot: { status: 'offline', error: 'x' } }), undefined);
});

test('a failed first read ends the spinner with its own words; a later failure stays the banner\'s', () => {
  assert.deepEqual(load({ snapshot: { status: 'offline', error: 'SSH command timed out; no input is retried automatically' } }),
    { state: 'failed', message: 'SSH command timed out; no input is retried automatically' });
  assert.deepEqual(load({ snapshot: { status: 'error', error: 'Session mapping changed' } }), { state: 'failed', message: 'Session mapping changed' });
  // watchSession itself rejected (the folder is gone, …).
  assert.deepEqual(load({ openError: 'Unknown workspace' }), { state: 'failed', message: 'Unknown workspace' });
  assert.deepEqual(load({ openError: 'Unknown workspace', snapshot: { status: 'connecting' } }), { state: 'failed', message: 'Unknown workspace' });
  // Its machine disconnected meanwhile: offline with no reason.
  assert.deepEqual(load({ snapshot: { status: 'offline' } }), { state: 'failed', message: disconnected });
  // Claude Code's own error state is no failure to read it.
  assert.equal(load({ snapshot: { status: 'error' } }), undefined);
  // Messages shown: the error banner above them says it, as before.
  assert.equal(load({ shown: true, snapshot: { status: 'offline', error: 'x' } }), undefined);
  assert.equal(load({ shown: true, openError: 'x' }), undefined);
});

test('the spinner waits a moment, so a quick read shows no flash', () => {
  assert.ok(LOAD_SPINNER_DELAY_MS >= 200 && LOAD_SPINNER_DELAY_MS <= 500, String(LOAD_SPINNER_DELAY_MS));
});
