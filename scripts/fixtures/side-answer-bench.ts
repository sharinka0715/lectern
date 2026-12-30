// Closed /btw panel, no changes to the main conversation or terminal.
// Measure both structured clones separately from the V8 size estimates.
import assert from 'node:assert/strict';
import { serialize } from 'node:v8';
import { btwState, type BtwMemory } from '../../src/main/btw-memory';
import { SnapshotWireReceiver, SnapshotWireSender } from '../../src/shared/snapshot-wire';
import type { SessionSnapshot } from '../../src/shared/types';

export function benchSideAnswers() {
  for (const count of [0, 1, 8, 50]) {
    const memory: BtwMemory = { pane: '%3', pid: 9, open: false, exchanges: Array.from({ length: count }, (_, id) => ({
      id: String(id), question: '问题' + id, status: 'done', at: id,
      answer: Array.from({ length: 64 }, (_, n) => ({ indent: 0, runs: [
        { text: `输出${id} 行 ${n} ` + '中文样本与 mixed text '.repeat(6) }, { bold: true, text: '尾部' },
      ] })),
    })) };
    const source: SessionSnapshot = { workspaceId: 'w', sessionId: 's', messages: [], status: 'working', screen: '', activity: [] };
    const target = {}, seen = new Map<string, number>();
    const sender = new SnapshotWireSender(), bridge = new SnapshotWireReceiver(), ui = new SnapshotWireReceiver();
    const poll = () => {
      const start = performance.now();
      const wire = sender.encode(target, { ...source, btw: count ? btwState(memory) : undefined });
      const first = structuredClone(wire);
      const posted = bridge.forwardFor(seen, first, bridge.decode(first)!);
      const result = ui.decode(structuredClone(posted))!;
      const elapsed = performance.now() - start;
      assert.equal(result.btw?.exchanges.length ?? 0, count);
      if (count) assert.equal(result.btw!.exchanges.at(-1)?.answer?.at(-1)?.runs.at(-1)?.text, '尾部');
      return { elapsed, wire, posted };
    };
    const bytes = ({ wire, posted }: ReturnType<typeof poll>) => [serialize(wire).byteLength, serialize(posted).byteLength];
    const firstBytes = bytes(poll()), repeatBytes = bytes(poll());
    global.gc?.();
    const samples = Array.from({ length: 24 }, () => poll().elapsed).sort((a, b) => a - b);
    console.log(JSON.stringify({ count, firstBytes, repeatBytes, medianMs: +((samples[11] + samples[12]) / 2).toFixed(3) }));
  }
}
