// Reproduce just the local parser cost. Each row stands for a truncated
// prompt from the remote scan. The byte offsets are synthetic.
import assert from 'node:assert/strict';
import { parseAgyTurnIndex } from '../../src/agy/turn-index';
import { parseTurnIndex } from '../../src/backend/turn-index';
import { parseCodexTurnIndex } from '../../src/codex/turn-index';

const sessionId = '10000000-0000-4000-8000-000000000001';
const context = { conversation: sessionId, sessionId, rollout: sessionId, cwd: '/fixture' };
const parsers = {
  claude: (text: string) => parseTurnIndex(text, sessionId),
  agy: (text: string) => parseAgyTurnIndex(text, context),
  codex: (text: string) => parseCodexTurnIndex(text, context),
};

export function benchTurnIndex() {
  for (const count of [500, 10_000, 50_000]) for (const [agent, parse] of Object.entries(parsers)) {
    const input = Array.from({ length: count }, (_, i) => {
      const id = '11111111-2222-4333-8444-' + String(i).padStart(12, '0');
      const prompt = 'Prompt ' + i + ' 🐾';
      const detail = agent === 'codex' ? `${i}\t\t0\tP\t1\n{}\nP\t${prompt}"`
        : (agent === 'claude' ? id + '\t' : '') + `\t0\t1\n{"content":"${prompt}"}`;
      return `T\t${i * 128}\t${detail}\nR\tanswer ${i}"\n`;
    }).join('');
    const samplesMs = [];
    for (let i = 0; i < (count === 500 ? 1 : 3); i++) {
      global.gc?.();
      const start = performance.now();
      const { entries } = parse(input);
      samplesMs.push(+(performance.now() - start).toFixed(1));
      assert.equal(entries.length, count);
      assert.equal(entries[0].prompt, 'Prompt 0 🐾');
      assert.equal(entries.at(-1)?.prompt, `Prompt ${count - 1} 🐾`);
      assert.equal(entries.at(-1)?.reply, `answer ${count - 1}`);
      assert.equal(entries.at(-1)?.offset, (count - 1) * 128);
    }
    console.log(JSON.stringify({ agent, count, bytes: Buffer.byteLength(input), samplesMs }));
  }
}
