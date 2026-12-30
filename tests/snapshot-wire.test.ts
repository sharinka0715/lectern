import assert from 'node:assert/strict';
import test from 'node:test';
import { reuseProjected } from '../src/core/message-display';
import { retainSnapshotKeys, SnapshotWireReceiver, SnapshotWireSender } from '../src/shared/snapshot-wire';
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

  // Even a single unchanged row is reusable.
  const msgs2 = [...msgs, makeMsg('m2', 'world')];
  const wire3 = sender.encode(win, makeSnapshot('w1', 's1', msgs2, { screenCapturedAt: 't3' }));
  assert.deepEqual(wire3.messages, msgs2.slice(1));
  assert.equal(wire3._messagesPatch?.prefix, 1);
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

test('long transcript updates send just the changed suffix through both hops, with full recovery for a late listener', () => {
  const sender = new SnapshotWireSender(), win = {}, bridge = new SnapshotWireReceiver();
  const current = new SnapshotWireReceiver(), seen = new Map<string, number>();
  const post = (messages: ChatMessage[]) => structuredClone(sender.encode(win, makeSnapshot('w', 's', messages)));
  const history = Array.from({ length: 5000 }, (_, n) => makeMsg('a' + n, '文本'.repeat(64)));
  const first = post(history), hydrated = bridge.decode(first)!;
  const initial = current.decode(structuredClone(bridge.forwardFor(seen, first, hydrated)))!;
  const newer = [...history.slice(0, -1), makeMsg('a4999', 'changed'), makeMsg('new', 'added')];
  const update = post(newer);
  assert.equal(update.messages?.length, 2, 'the unchanged 4999 messages never cross IPC again');
  assert.equal(new SnapshotWireReceiver().decode(update), undefined, 'a patch cannot stand alone');
  const full = bridge.decode(update)!;
  assert.deepEqual(full.messages, newer);
  const delta = bridge.forwardFor(seen, update, full);
  assert.equal(delta.messages?.length, 2, 'the bridge does not expand the patch for a current listener');
  const rendered = current.decode(structuredClone(delta))!;
  assert.equal(rendered.messages[0], initial.messages[0]);
  assert.deepEqual(rendered.messages, newer);
  assert.equal(initial.messages.length, 5000, 'previous render stays immutable');
  const late = new SnapshotWireReceiver();
  const seed = bridge.forwardFor(new Map(), update, full);
  assert.deepEqual(late.decode(structuredClone(seed))!.messages, newer);
  assert.equal(current.decode(delta), undefined, 'expired base sequence is rejected');
  const shortened = post(newer.slice(0, -100));
  assert.deepEqual(bridge.decode(shortened)!.messages, newer.slice(0, -100));
  const replaced = post([makeMsg('start', 'earlier'), ...history]);
  assert.deepEqual(bridge.decode(replaced)!.messages, replaced.messages, 'prepending replaces the prefix');
});

test('unchanged scrollback is reused across both hops, independently of messages, including late listeners', () => {
  const sender = new SnapshotWireSender(), preload = new SnapshotWireReceiver(), win = {};
  const normal = new SnapshotWireReceiver(), seen = new Map<string, number>();
  const messages = Array.from({ length: 10 }, (_, i) => makeMsg(String(i), 'ok'));
  const a = '长屏'.repeat(8192), b = a + ' changed';
  const read = (screen: string, rows = messages) => {
    const snapshot = makeSnapshot('w', 's', rows, { screen, viewport: 'current' });
    const packet = structuredClone(sender.encode(win, snapshot));
    const hydrated = preload.decode(packet)!;
    const forwarded = preload.forwardFor(seen, packet, hydrated);
    assert.deepEqual(normal.decode(structuredClone(forwarded)), snapshot);
    const late = preload.forwardFor(new Map(), packet, hydrated);
    assert.deepEqual(new SnapshotWireReceiver().decode(late), snapshot);
    return { packet, forwarded };
  };
  assert.equal(read(a).packet.screen, a);
  const idle = read(a);
  assert.equal(idle.packet.screen, '');
  assert.equal(idle.forwarded.screen, '');
  assert.equal(new SnapshotWireReceiver().decode(idle.packet), undefined);
  assert.equal(read(b).forwarded.screen, b);
  assert.equal(normal.decode(idle.packet), undefined, 'reject an old capture base even for the same messages');
  const appended = read(b, [...messages, makeMsg('new', '✅')]);
  assert.equal(appended.forwarded.screen, '');
  assert.equal(appended.forwarded.messages?.length, 1);
  assert.equal(read('small').forwarded.screen, 'small');
  sender.reset(win);
  assert.equal(read(a).forwarded.screen, a);
});

test('an unsequenced preview survives an old heartbeat, then the next real append recovers both hops', () => {
  const sender = new SnapshotWireSender(), target = {};
  const preload = new SnapshotWireReceiver(), renderer = new SnapshotWireReceiver(), seen = new Map<string, number>();
  const rows = Array.from({ length: 12 }, (_, i) => makeMsg('id' + i, 'reply ' + i));
  let screen = 'screen'.repeat(2000);
  let btw: SessionSnapshot['btw'];
  const snapshot = (messages: ChatMessage[]) => makeSnapshot('w', 'chat', messages, { screen, btw });
  const post = (messages: ChatMessage[]) => structuredClone(sender.encode(target, snapshot(messages)));
  const deliver = (packet: ReturnType<typeof post>) => {
    const hydrated = preload.decode(packet);
    assert.ok(hydrated);
    const wire = preload.forwardFor(seen, packet, hydrated);
    return renderer.decode(structuredClone(wire))!;
  };
  assert.deepEqual(deliver(post(rows)), snapshot(rows));
  const preview = snapshot([...rows.slice(0, -1), makeMsg('id11', 'temporary')]);
  assert.equal(deliver(preview).messages.at(-1)?.text, 'temporary');
  assert.equal(preload.decode(post(rows)), undefined);
  // Main can advance its scrollback while the renderer is still showing the
  // unsequenced preview. Do not let that heartbeat replace the overlay.
  screen = 'terminal advanced 🧭'.repeat(500);
  btw = { open: true, exchanges: [{ id: 'side', at: 2, status: 'answering', question: 'started' }] };
  assert.equal(preload.decode(post(rows)), undefined);
  const grown = [...rows, makeMsg('id12', 'persisted')], delta = post(grown);
  assert.equal(delta.messages?.length, 1);
  assert.equal(delta._reuseScreen, true);
  assert.equal(delta._reuseBtw, true);
  assert.deepEqual(deliver(delta), snapshot(grown));
  assert.deepEqual(deliver(post(grown)), snapshot(grown));
});

test('both IPC hops recover after tab eviction, window reload and listener replacement in two workspaces', () => {
  const sender = new SnapshotWireSender();
  const tabs = Array.from({ length: 12 }, (_, i) =>
    makeSnapshot('workspace' + i % 2, 'shared' + Math.floor(i / 2), [makeMsg('0', 'tab ' + i)]));
  const listener = () => ({ seen: new Map<string, number>(), ui: new SnapshotWireReceiver() });
  const windowState = () => ({ preload: new SnapshotWireReceiver(), ...listener() });
  const windows = [windowState(), windowState()];
  for (let i = 0; i < 96; i++) {
    const index = i % tabs.length;
    const tab = tabs[index];
    const next = { ...tab, screen: (index + ':' + i).repeat(i % 5 ? 1600 : 1),
      messages: [...tab.messages, makeMsg(String(i + 1), 'round ' + i)] };
    for (const win of windows) {
      const deliver = (snapshot: SessionSnapshot) => {
        const raw = structuredClone(sender.encode(win, snapshot));
        const hydrated = win.preload.decode(raw);
        assert.deepEqual(hydrated, snapshot);
        const forwarded = win.preload.forwardFor(win.seen, raw, hydrated);
        assert.deepEqual(win.ui.decode(structuredClone(forwarded)), snapshot);
        assert.ok(win.seen.size <= 4);
        return raw;
      };
      // Twelve different keys have passed since the last visit. A delta cannot be used.
      assert.deepEqual(deliver(tab).messages, tab.messages);
      const delta = deliver(next);
      assert.equal(delta._messagesSeq !== undefined && delta._messagesPatch?.prefix, tab.messages.length);
      if (win === windows[0] && i % 3 === 0) Object.assign(win, listener());
      assert.equal(deliver(next)._reuseScreen, next.screen.length >= 4096 ? true : undefined);
      if (win === windows[1] && i % 4 === 0) {
        sender.reset(win);
        Object.assign(win, windowState());
        assert.deepEqual(deliver(next).messages, next.messages);
      }
    }
    tabs[index] = next;
  }
});

test('closing tabs releases old messages and scrollback at both hops without flushing other windows', () => {
  const sender = new SnapshotWireSender(), a = {}, b = {};
  const preload = new SnapshotWireReceiver(), ui = new SnapshotWireReceiver(), seen = new Map<string, number>();
  const tabs = Array.from({ length: 8 }, (_, i) =>
    makeSnapshot('project' + i, 'same', [makeMsg('reply', 'old ' + i)], { screen: '窗口'.repeat(3000) }));
  const deliver = (snapshot: SessionSnapshot) => {
    const packet = structuredClone(sender.encode(a, snapshot));
    const hydrated = preload.decode(packet)!;
    const next = preload.forwardFor(seen, packet, hydrated);
    assert.deepEqual(ui.decode(structuredClone(next)), snapshot);
    return packet;
  };
  const initial = tabs.map(deliver);
  sender.encode(b, tabs[6]);
  const trim = (open: SessionSnapshot[]) => {
    const update = sender.retain(a, open)!;
    assert.equal(preload.decode(update), undefined);
    retainSnapshotKeys(seen, update._keepSnapshots);
    assert.equal(ui.decode(structuredClone(update)), undefined);
    return update;
  };
  assert.equal(trim([tabs[7]])._keepSnapshots.length, 1);
  assert.equal(seen.size, 1);
  for (const i of [0, 6]) {
    const { messages: _m, _messagesSeq, ...rest } = initial[i];
    assert.equal(typeof _messagesSeq, 'number');
    const stale = { ...rest, _messagesReuseSeq: _messagesSeq! };
    assert.equal(preload.decode(stale), undefined);
    assert.equal(ui.decode(stale), undefined);
  }
  assert.ok(deliver(tabs[7])._messagesReuseSeq);
  assert.equal(sender.encode(b, tabs[6])._reuseScreen, true);
  assert.deepEqual(trim([])._keepSnapshots, []);
  assert.equal(seen.size, 0);
  for (const i of [6, 7]) {
    const fresh = deliver(tabs[i]);
    assert.deepEqual(fresh.messages, tabs[i].messages);
    assert.equal(fresh.screen, tabs[i].screen);
  }
});

test('loading an older page sends only new rows through both hops and keeps a corrected first row', () => {
  const sender = new SnapshotWireSender(), target = {}, preload = new SnapshotWireReceiver();
  const seen = new Map<string, number>(), ui = new SnapshotWireReceiver();
  const history = Array.from({ length: 2000 }, (_, i) => makeMsg(String(i), '回答 ' + i));
  const send = (rows: ChatMessage[]) => structuredClone(sender.encode(target, makeSnapshot('w', 's', rows)));
  const initial = send(history);
  const first = ui.decode(structuredClone(preload.forwardFor(seen, initial, preload.decode(initial)!)))!;
  const earlier = makeMsg('prior', '早期 🐾'), repaired = makeMsg('0', '补齐开头');
  const rows = reuseProjected(history, [earlier, repaired, ...structuredClone(history.slice(1))]);
  const head = send(rows);
  assert.deepEqual(head.messages?.map(item => item.id).slice(0, 3), ['prior', '0']);
  assert.equal(head.messages?.length, 2);
  const hydrated = preload.decode(head)!;
  const forwarded = preload.forwardFor(seen, head, hydrated);
  assert.equal(forwarded.messages?.length, 2);
  const current = ui.decode(structuredClone(forwarded))!;
  assert.deepEqual(current.messages, rows);
  assert.equal(current.messages[2], first.messages[1]);
  assert.equal(first.messages[0].text, '回答 0');
  assert.deepEqual(new SnapshotWireReceiver().decode(
    structuredClone(preload.forwardFor(new Map(), head, hydrated)))!.messages, rows);
  assert.equal(ui.decode(head), undefined, 'stale base after the prepend');
});

test('patches keep disjoint edges, reject malformed spans and remove an entire middle', () => {
  const sender = new SnapshotWireSender(), target = {}, receiver = new SnapshotWireReceiver();
  const [a, b, c] = ['a', 'b', 'c'].map(id => makeMsg(id, id));
  const send = (rows: ChatMessage[]) => structuredClone(sender.encode(target, makeSnapshot('w', 's', rows)));
  const original = receiver.decode(send([a, b, c]))!;
  const next = send([a, c]);
  assert.ok(next._messagesSeq !== undefined && next._messagesPatch);
  assert.deepEqual(next.messages, []);
  const base = next._messagesPatch.base;
  for (const [prefix, suffix] of [[-1, 1], [1, -1], [0, 0], [1, 3], [2, 2], [0.25, 2], [1, NaN]]) {
    assert.equal(receiver.decode({ ...next, _messagesPatch: { base, prefix, suffix } }), undefined);
  }
  const hydrated = receiver.decode(next)!;
  assert.deepEqual(hydrated.messages, [a, c]);
  assert.equal(hydrated.messages[0], original.messages[0]);
  assert.equal(hydrated.messages[1], original.messages[2]);
  const restored = send([a, b, c]);
  assert.deepEqual(restored.messages, [b]);
  assert.deepEqual(receiver.decode(restored)!.messages, [a, b, c]);
});

test('closed side answers cross both IPC hops once and cannot survive an explicit clear or eviction', () => {
  const sender = new SnapshotWireSender(), target = {}, other = {};
  const bridge = new SnapshotWireReceiver(), ui = new SnapshotWireReceiver(), seen = new Map<string, number>();
  const rows = [makeMsg('m', 'reply')], screen = 'terminal'.repeat(900);
  const btw: NonNullable<SessionSnapshot['btw']> = { open: false, exchanges: [
    { id: 'side', at: 1, status: 'done', question: 'question', answer: [{ indent: 0, runs: [{ text: 'answer'.repeat(5000) }] }] },
  ] };
  const chat = makeSnapshot('w', 's', rows, { screen, btw });
  const deliver = (next: SessionSnapshot) => {
    const raw = structuredClone(sender.encode(target, next));
    const hydrated = bridge.decode(raw)!;
    const posted = structuredClone(bridge.forwardFor(seen, raw, hydrated));
    const result = ui.decode(posted);
    assert.deepEqual(result, next);
    return { raw, posted, hydrated, result };
  };
  const first = deliver(chat);
  assert.deepEqual(first.posted.btw, btw);
  const later = deliver(chat);
  assert.equal(later.raw.btw, undefined);
  assert.equal(later.posted.btw, undefined);
  assert.equal(later.result!.btw, first.result!.btw);
  assert.equal(new SnapshotWireReceiver().decode(later.raw), undefined);
  assert.equal(bridge.decode({ ...later.raw, _btwSeq: -1 }), undefined);
  assert.equal(bridge.decode({ ...later.raw, _btwSeq: 9001 }), undefined);
  assert.deepEqual(sender.encode(other, chat).btw, btw);
  const next = { ...chat, messages: [...rows, makeMsg('a', 'added')] };
  const patch = deliver(next);
  assert.equal(patch.posted.btw, undefined);
  assert.equal(patch.posted.messages?.length, 1);
  // If this sequence is forwarded twice, keep both capture IDs on the
  // duplicate. The following heartbeat may use only these references.
  const again = bridge.forwardFor(seen, patch.raw, patch.hydrated);
  assert.deepEqual(ui.decode(structuredClone(again)), next);
  deliver(next);
  const replacement = bridge.forwardFor(new Map(), patch.raw, patch.hydrated);
  assert.deepEqual(new SnapshotWireReceiver().decode(replacement), next);
  deliver({ ...next, btw: { ...btw, open: true } });
  deliver({ ...next, btw: undefined });
  assert.deepEqual(deliver(next).posted.btw, btw);
  bridge.decode(sender.retain(target, [])!);
  assert.equal(bridge.decode(patch.raw), undefined);
  assert.deepEqual(deliver(next).posted.btw, btw);
});
