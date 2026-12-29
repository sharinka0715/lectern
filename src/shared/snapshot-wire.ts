import type { ChatMessage, SessionSnapshot } from './types';

/** Wire form of a SessionSnapshot over IPC: unchanged `messages` arrays are omitted by sequence number. */
export type SnapshotWirePacket =
  | (SessionSnapshot & { _messagesSeq?: number; _messagesReuseSeq?: undefined })
  | (Omit<SessionSnapshot, 'messages'> & { messages?: undefined; _messagesSeq?: undefined; _messagesReuseSeq: number });

const SENDER_CACHE_LIMIT = 32;
const RECEIVER_CACHE_LIMIT = 64;

const scopeKey = (snapshot: Pick<SessionSnapshot, 'workspaceId' | 'sessionId'>) =>
  `${snapshot.workspaceId}\0${snapshot.sessionId}`;

function setLru<K, V>(map: Map<K, V>, key: K, value: V, limit: number) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value!);
}

/** Main-process encoder: avoids cloning unchanged multi-megabyte `messages` arrays over IPC per target. */
export class SnapshotWireSender<Target extends object = object> {
  private readonly sent = new WeakMap<Target, Map<string, { ref: readonly ChatMessage[]; seq: number }>>();
  private nextSeq = 0;

  reset(target: Target) {
    this.sent.delete(target);
  }

  encode(target: Target, snapshot: SessionSnapshot): SnapshotWirePacket {
    const key = scopeKey(snapshot);
    let cache = this.sent.get(target);
    if (!cache) this.sent.set(target, cache = new Map());
    const existing = cache.get(key);
    if (existing && existing.ref === snapshot.messages) {
      setLru(cache, key, existing, SENDER_CACHE_LIMIT);
      const { messages: _omitted, ...rest } = snapshot;
      return { ...rest, _messagesReuseSeq: existing.seq };
    }
    const seq = ++this.nextSeq;
    setLru(cache, key, { ref: snapshot.messages, seq }, SENDER_CACHE_LIMIT);
    return { ...snapshot, _messagesSeq: seq };
  }
}

/** Receiver-side decoder (preload & renderer): restores the exact cached `messages` array reference on reuse packets. */
export class SnapshotWireReceiver {
  private readonly cache = new Map<string, { seq: number; messages: ChatMessage[] }>();

  clear() {
    this.cache.clear();
  }

  decode(packet: SnapshotWirePacket | SessionSnapshot): SessionSnapshot | undefined {
    if (!packet || typeof packet !== 'object') return undefined;
    const key = scopeKey(packet);
    const wire = packet as SnapshotWirePacket;
    if (typeof wire._messagesReuseSeq === 'number') {
      const cached = this.cache.get(key);
      if (!cached || cached.seq !== wire._messagesReuseSeq) return undefined;
      setLru(this.cache, key, cached, RECEIVER_CACHE_LIMIT);
      const { _messagesReuseSeq: _r, _messagesSeq: _s, messages: _m, ...rest } = wire as Record<string, unknown>;
      return { ...(rest as Omit<SessionSnapshot, 'messages'>), messages: cached.messages };
    }
    if (typeof wire._messagesSeq === 'number' && Array.isArray(wire.messages)) {
      setLru(this.cache, key, { seq: wire._messagesSeq, messages: wire.messages }, RECEIVER_CACHE_LIMIT);
      const { _messagesReuseSeq: _r, _messagesSeq: _s, ...rest } = wire as unknown as Record<string, unknown>;
      return rest as unknown as SessionSnapshot;
    }
    // Raw snapshot (e.g. direct webContents.send in tests): clear any stale wire cache entry and pass through.
    this.cache.delete(key);
    return Array.isArray(packet.messages) ? packet as SessionSnapshot : undefined;
  }

  /** Build a wire packet for a downstream listener (e.g. preload -> main world across contextBridge).
   * Sends full `messages` once per listener per `seq`, then compact `_messagesReuseSeq` thereafter. */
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
      const { messages: _omitted, ...rest } = hydrated;
      return { ...rest, _messagesReuseSeq: seq };
    }
    setLru(seenByListener, key, seq, SENDER_CACHE_LIMIT);
    return { ...hydrated, _messagesSeq: seq };
  }
}
