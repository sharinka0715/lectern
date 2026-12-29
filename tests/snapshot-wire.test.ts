import assert from 'node:assert/strict';
import test from 'node:test';
import { SnapshotWireReceiver, SnapshotWireSender } from '../src/shared/snapshot-wire';
import type { ChatMessage, SessionSnapshot } from '../src/shared/types';

const makeMsg = (id: string, text: string): ChatMessage => ({
  id,
  role: 'assistant',
  text,
  tools: [],
  source: 'jsonl',
  status: 'complete',
});

const makeSnapshot = (workspaceId: string, sessionId: string, messages: ChatMessage[], extra: Partial<SessionSnapshot> = {}): SessionSnapshot => ({
  workspaceId,
  sessionId,
  status: 'working',
  messages,
  screen: '',
  activity: [],
  ...extra,
});

test('SnapshotWireSender omits unchanged messages array reference and Receiver restores exact reference', () => {
  const sender = new SnapshotWireSender<object>();
  const receiver = new SnapshotWireReceiver();
  const win = {};
  const msgs = [makeMsg('m1', 'hello')];

  const wire1 = sender.encode(win, makeSnapshot('w1', 's1', msgs, { screenCapturedAt: 't1' }));
  assert.equal(typeof wire1._messagesSeq, 'number');
  assert.equal(wire1._messagesReuseSeq, undefined);
  assert.equal(wire1.messages, msgs);

  // Simulate IPC structured clone across processes
  const dec1 = receiver.decode(structuredClone(wire1))!;
  assert.equal(dec1.screenCapturedAt, 't1');
  assert.deepEqual(dec1.messages, msgs);
  assert.equal('_messagesSeq' in dec1, false);

  // Unchanged messages reference on next poll: messages omitted on wire
  const wire2 = sender.encode(win, makeSnapshot('w1', 's1', msgs, { screenCapturedAt: 't2' }));
  assert.equal(wire2.messages, undefined);
  assert.equal(wire2._messagesReuseSeq, wire1._messagesSeq);

  const dec2 = receiver.decode(structuredClone(wire2))!;
  assert.equal(dec2.screenCapturedAt, 't2');
  assert.equal(dec2.messages, dec1.messages, 'exact same JS array reference preserved in receiver');
  assert.equal('_messagesReuseSeq' in dec2, false);

  // New messages reference: sends full messages with new seq
  const msgs2 = [...msgs, makeMsg('m2', 'world')];
  const wire3 = sender.encode(win, makeSnapshot('w1', 's1', msgs2, { screenCapturedAt: 't3' }));
  assert.equal(wire3.messages, msgs2);
  assert.notEqual(wire3._messagesSeq, wire1._messagesSeq);

  const dec3 = receiver.decode(structuredClone(wire3))!;
  assert.notEqual(dec3.messages, dec1.messages);
  assert.equal(dec3.messages.length, 2);
});

test('SnapshotWireSender.reset forces full messages after reload and isolates multiple windows', () => {
  const sender = new SnapshotWireSender<object>();
  const winA = {};
  const winB = {};
  const msgs = [makeMsg('m1', 'hello')];

  const a1 = sender.encode(winA, makeSnapshot('w1', 's1', msgs));
  const b1 = sender.encode(winB, makeSnapshot('w1', 's1', msgs));
  assert.ok(Array.isArray(a1.messages));
  assert.ok(Array.isArray(b1.messages));

  sender.reset(winA);
  const a2 = sender.encode(winA, makeSnapshot('w1', 's1', msgs));
  const b2 = sender.encode(winB, makeSnapshot('w1', 's1', msgs));
  assert.ok(Array.isArray(a2.messages), 'reset window receives full messages again');
  assert.equal(b2.messages, undefined, 'other window continues reusing cached messages');
});

test('SnapshotWireReceiver.forwardFor hydrates once for late-subscribing listeners then forwards compact reuse', () => {
  const sender = new SnapshotWireSender<object>();
  const preloadReceiver = new SnapshotWireReceiver();
  const rendererReceiver = new SnapshotWireReceiver();
  const win = {};
  const msgs = [makeMsg('m1', 'first')];

  // Poll 1 arrives before renderer subscribes: preload caches it
  const wire1 = structuredClone(sender.encode(win, makeSnapshot('w1', 's1', msgs, { screenCapturedAt: 't1' })));
  const hyd1 = preloadReceiver.decode(wire1)!;
  assert.equal(hyd1.messages.length, 1);

  // Renderer subscribes now with empty seen map
  const seen = new Map<string, number>();

  // Poll 2 arrives as compact reuse packet from main
  const wire2 = structuredClone(sender.encode(win, makeSnapshot('w1', 's1', msgs, { screenCapturedAt: 't2' })));
  assert.equal(wire2.messages, undefined);
  const hyd2 = preloadReceiver.decode(wire2)!;
  const fwd2 = preloadReceiver.forwardFor(seen, wire2, hyd2);
  assert.ok(Array.isArray(fwd2.messages), 'first packet for late listener is hydrated with full messages');
  assert.equal(typeof fwd2._messagesSeq, 'number');
  const ren2 = rendererReceiver.decode(structuredClone(fwd2))!;
  assert.deepEqual(ren2.messages, msgs);

  // Poll 3: renderer already saw this seq, so preload forwards compact reuse packet across contextBridge
  const wire3 = structuredClone(sender.encode(win, makeSnapshot('w1', 's1', msgs, { screenCapturedAt: 't3' })));
  const hyd3 = preloadReceiver.decode(wire3)!;
  const fwd3 = preloadReceiver.forwardFor(seen, wire3, hyd3);
  assert.equal(fwd3.messages, undefined, 'compact reuse across contextBridge');
  const ren3 = rendererReceiver.decode(structuredClone(fwd3))!;
  assert.equal(ren3.messages, ren2.messages, 'renderer keeps exact same array reference');
});

test('SnapshotWireReceiver passes raw snapshots through untouched and invalidates stale cache', () => {
  const sender = new SnapshotWireSender<object>();
  const receiver = new SnapshotWireReceiver();
  const win = {};
  const msgs = [makeMsg('m1', 'cached')];

  const wire1 = structuredClone(sender.encode(win, makeSnapshot('w1', 's1', msgs)));
  receiver.decode(wire1);

  const raw = makeSnapshot('w1', 's1', [makeMsg('m9', 'direct test send')]);
  const decoded = receiver.decode(raw)!;
  assert.equal(decoded, raw);
  assert.equal(decoded.messages[0].id, 'm9');

  // Stale reuse packet after raw injection cannot silently resurrect stale messages
  const wire2 = structuredClone(sender.encode(win, makeSnapshot('w1', 's1', msgs)));
  assert.equal(receiver.decode(wire2), undefined);
});
