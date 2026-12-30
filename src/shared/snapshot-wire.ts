import type { ChatMessage, SessionSnapshot } from './types';

/** A patch carries the changed middle only. Prefix and suffix are counts
 * retained from opposite ends of a previously received immutable array. */
type MessagesPatch = { base: number; prefix: number; suffix: number };
type ScreenBase = { id: number; text: string };
type SideBase = { id: number; state: NonNullable<SessionSnapshot['btw']> };
type Captures = { screen?: ScreenBase; side?: SideBase };
type CaptureWire = { _screenSeq?: number; _reuseScreen?: true; _btwSeq?: number; _reuseBtw?: true };
export type SnapshotWirePacket = CaptureWire & (
  | (SessionSnapshot & { _messagesSeq?: number; _messagesReuseSeq?: undefined; _messagesPatch?: MessagesPatch })
  | (Omit<SessionSnapshot, 'messages'> & { messages?: undefined; _messagesSeq?: undefined; _messagesReuseSeq: number }));

/** An ordered control packet. Only the sender knows which bases are still
 * eligible for future deltas. A closed tab should release them at both hops. */
export type SnapshotRetention = { _keepSnapshots: string[] };
export type SnapshotWireEvent = SnapshotWirePacket | SnapshotRetention;

export function retainSnapshotKeys<T>(cache: Map<string, T>, keep: readonly string[]) {
  for (const key of cache.keys()) if (!keep.includes(key)) cache.delete(key);
}

// Readers keep open transcripts separately. A window needs only a few recent IPC bases.
const SENDER_CACHE_LIMIT = 4;
const RECEIVER_CACHE_LIMIT = 8;

const scopeKey = (snapshot: Pick<SessionSnapshot, 'workspaceId' | 'sessionId'>) =>
  `${snapshot.workspaceId}\0${snapshot.sessionId}`;

function setLru<K, V>(map: Map<K, V>, key: K, value: V, limit: number) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value!);
}

/** Main-process encoder: avoids cloning unchanged multi-megabyte `messages` arrays over IPC per target. */
export class SnapshotWireSender<Target extends object = object> {
  private readonly sent = new WeakMap<Target, Map<string, Captures & { ref: readonly ChatMessage[]; seq: number }>>();
  private nextSeq = 0;
  private nextScreen = 0;
  private nextSide = 0;

  reset(target: Target) {
    this.sent.delete(target);
  }

  retain(target: Target, chats: Pick<SessionSnapshot, 'workspaceId' | 'sessionId'>[]): SnapshotRetention | undefined {
    const cache = this.sent.get(target);
    if (!cache?.size) return;
    const open = new Set(chats.map(scopeKey));
    for (const key of cache.keys()) if (!open.has(key)) cache.delete(key);
    // The receivers have larger LRUs. Also release any older entries that
    // no longer exist on the sender, even if this window still has many tabs.
    return { _keepSnapshots: [...cache.keys()] };
  }

  encode(target: Target, snapshot: SessionSnapshot): SnapshotWirePacket {
    const key = scopeKey(snapshot);
    let cache = this.sent.get(target);
    if (!cache) this.sent.set(target, cache = new Map());
    const existing = cache.get(key);
    // Tmux scrollback changes independently of JSONL. Share only large, byte-identical
    // captures on an ordered channel, always sending viewport and observation time.
    const reuse = existing?.screen?.text === snapshot.screen;
    const screen = reuse ? existing!.screen : snapshot.screen.length >= 4096
      ? { id: ++this.nextScreen, text: snapshot.screen } : undefined;
    // Side answers can be large even after closing their panel and can
    // change without a new terminal frame or any main transcript change.
    const sameSide = existing?.side && existing.side.state === snapshot.btw;
    const side = sameSide ? existing.side : snapshot.btw ? { id: ++this.nextSide, state: snapshot.btw } : undefined;
    const payload = screen || side ? { ...snapshot,
      ...(screen && { _screenSeq: screen.id }),
      ...(reuse && { screen: '', _reuseScreen: true as const }),
      ...(side && { _btwSeq: side.id }),
      ...(sameSide && { btw: undefined, _reuseBtw: true as const }),
    } : snapshot;
    if (existing && existing.ref === snapshot.messages) {
      existing.screen = screen;
      existing.side = side;
      setLru(cache, key, existing, SENDER_CACHE_LIMIT);
      const { messages: _omitted, ...rest } = payload;
      return { ...rest, _messagesReuseSeq: existing.seq };
    }
    const seq = ++this.nextSeq;
    setLru(cache, key, { ref: snapshot.messages, seq, screen, side }, SENDER_CACHE_LIMIT);
    if (existing) {
      const limit = Math.min(existing.ref.length, snapshot.messages.length);
      let prefix = 0, suffix = 0;
      while (prefix < limit && existing.ref[prefix] === snapshot.messages[prefix]) prefix++;
      while (suffix < limit - prefix &&
          existing.ref[existing.ref.length - 1 - suffix] === snapshot.messages[snapshot.messages.length - 1 - suffix]) suffix++;
      if (prefix || suffix) return { ...payload, messages: snapshot.messages.slice(prefix, snapshot.messages.length - suffix),
        _messagesSeq: seq, _messagesPatch: { base: existing.seq, prefix, suffix } };
    }
    // A full packet is also a recovery point after eviction, reload or unrelated history.
    return { ...snapshot, ...(screen && { _screenSeq: screen.id }),
      ...(side && { _btwSeq: side.id }), _messagesSeq: seq };
  }
}

/** Receiver-side decoder (preload & renderer): restores the exact cached `messages` array reference on reuse packets. */
export class SnapshotWireReceiver {
  private readonly cache = new Map<string, Captures & { seq: number; messages: ChatMessage[]; overlaid?: boolean }>();

  clear() {
    this.cache.clear();
  }

  decode(packet: SnapshotWireEvent | SessionSnapshot): SessionSnapshot | undefined {
    if (!packet || typeof packet !== 'object') return undefined;
    if ('_keepSnapshots' in packet) {
      retainSnapshotKeys(this.cache, packet._keepSnapshots);
      return undefined;
    }
    const key = scopeKey(packet);
    const { _screenSeq: id, _reuseScreen: reuse, _btwSeq: sideId, _reuseBtw: reuseSide, ...wire } = packet as SnapshotWirePacket;
    const cached = this.cache.get(key);
    if (id !== undefined && (!Number.isSafeInteger(id) || id < 1)) return undefined;
    if (reuse && (!cached?.screen || cached.screen.id !== id)) return undefined;
    const screen = reuse ? cached!.screen : id !== undefined ? { id, text: wire.screen } : undefined;
    if (screen) wire.screen = screen.text;
    if (sideId !== undefined && (!Number.isSafeInteger(sideId) || sideId < 1)) return undefined;
    if (reuseSide && (!cached?.side || cached.side.id !== sideId || wire.btw !== undefined)) return undefined;
    if (!reuseSide && sideId !== undefined && !wire.btw) return undefined;
    const side = reuseSide ? cached!.side : sideId !== undefined ? { id: sideId, state: wire.btw! } : undefined;
    if (side) wire.btw = side.state;
    if (typeof wire._messagesReuseSeq === 'number') {
      if (!cached || cached.seq !== wire._messagesReuseSeq) return undefined;
      // Even a heartbeat hidden by a preview advances both independent bases.
      // Otherwise a patch could refer to a capture the receiver never saved.
      cached.screen = screen;
      cached.side = side;
      setLru(this.cache, key, cached, RECEIVER_CACHE_LIMIT);
      if (cached.overlaid) return undefined;
      const { _messagesReuseSeq: _r, _messagesSeq: _s, messages: _m, ...rest } = wire as Record<string, unknown>;
      return { ...(rest as Omit<SessionSnapshot, 'messages'>), messages: cached.messages };
    }
    if (typeof wire._messagesSeq === 'number' && Array.isArray(wire.messages)) {
      const { _messagesReuseSeq: _r, _messagesSeq: seq, _messagesPatch: patch, messages: changed, ...rest } = wire;
      if (!Number.isSafeInteger(seq) || seq < 1) return undefined;
      let messages = changed;
      if ('_messagesPatch' in wire) {
        if (!patch || !cached || cached.seq !== patch.base || seq <= cached.seq) return undefined;
        const { prefix, suffix } = patch;
        if (!Number.isSafeInteger(prefix) || prefix < 0 || !Number.isSafeInteger(suffix) || suffix < 0
            || !(prefix + suffix) || prefix + suffix > cached.messages.length) return undefined;
        messages = cached.messages.slice(0, prefix).concat(changed,
          cached.messages.slice(cached.messages.length - suffix));
      }
      setLru(this.cache, key, { seq, messages, screen, side }, RECEIVER_CACHE_LIMIT);
      return { ...rest, messages };
    }
    // An unsequenced preview did not change the sender's base. Never let a heartbeat
    // restore the old UI over it. Keep the immutable base only for a new, explicitly
    // linked patch. forwardFor forgets this listener's seq, so the next
    // authoritative update crosses the bridge in full.
    if ('_messagesPatch' in wire || !Array.isArray(packet.messages)) return undefined;
    if (cached) cached.overlaid = true;
    return packet as SessionSnapshot;
  }

  /** Build a wire packet for a downstream listener (e.g. preload -> main world across contextBridge).
   * A late listener gets a full packet before it can accept patches or reuse packets. */
  forwardFor(
    seenByListener: Map<string, number>,
    incoming: SnapshotWirePacket | SessionSnapshot,
    hydrated: SessionSnapshot,
  ): SnapshotWirePacket {
    const key = scopeKey(hydrated);
    const wire = incoming as SnapshotWirePacket;
    const seq = typeof wire._messagesReuseSeq === 'number' ? wire._messagesReuseSeq
      : typeof wire._messagesSeq === 'number' ? wire._messagesSeq : undefined;
    if (seq === undefined) {
      seenByListener.delete(key);
      return hydrated;
    }
    if (seenByListener.get(key) === seq) {
      setLru(seenByListener, key, seq, SENDER_CACHE_LIMIT);
      if (wire._messagesReuseSeq === seq) return wire;
      const { messages: _omitted, ...rest } = hydrated;
      return { ...rest, _messagesReuseSeq: seq, ...(wire._screenSeq && { _screenSeq: wire._screenSeq }),
        ...(wire._btwSeq && { _btwSeq: wire._btwSeq }) };
    }
    const canPatch = wire._messagesSeq !== undefined && wire._messagesPatch !== undefined
      && seenByListener.get(key) === wire._messagesPatch.base;
    setLru(seenByListener, key, seq, SENDER_CACHE_LIMIT);
    return canPatch ? wire : { ...hydrated, _messagesSeq: seq,
      ...(wire._screenSeq && { _screenSeq: wire._screenSeq }),
      ...(wire._btwSeq && { _btwSeq: wire._btwSeq }) };
  }
}
