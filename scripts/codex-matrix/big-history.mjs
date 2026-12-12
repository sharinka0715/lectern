// A long Codex CLI conversation written straight into a CODEX_HOME, for the desktop tests and the load probe
// (scripts/probe-cli-load.ts): `turns` turns cloned from a real codex 0.177.3 turn of the sandbox's main sample
// (tests/fixtures/codex/transcripts/main: thread settings, turn context, the prompt as the model saw it and as typed,
// reasoning, the answer, usage, task_complete), every `compactEvery`-th a /compact (the sample's own), every
// `imageEvery`-th prompt with a PNG of about `imageBytes` pasted into it (as Codex writes one: the data URL in the
// model's view, the copy's path in the typed prompt). Optionally rewound after turn `rewindAt` (a `<thread>_<rollout>`
// file continues the history from there, as Codex writes one; the first file's later turns are the branch left
// behind), forked into a second thread at the end (`fork`), and the first file compressed (`zst`: .jsonl.zst, as Codex
// leaves rollouts older than a week). Placeholders only; the thread is not in Codex's state database (discovery lists
// it from the files). Returns the files written and the turns Lectern shows.
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { crc32, deflateSync, zstdCompressSync } from 'node:zlib';

const SAMPLE = new URL('../../tests/fixtures/codex/transcripts/main/rollout-2026-12-12T08-10-03-01a2694d-4df8-7723-9a5f-60beb52cad81.jsonl', import.meta.url);
const REWIND = new URL('../../tests/fixtures/codex/transcripts/main/rollout-2026-12-12T08-10-31-01a2694d-4df8-7723-9a5f-60beb52cad81_01a2694d-bb26-79e1-88fa-ad7371b7bab6.jsonl', import.meta.url);
const FORK = new URL('../../tests/fixtures/codex/transcripts/main/rollout-2026-12-12T08-10-35-01a2694d-cc10-7ee3-9919-577ddba197a4.jsonl', import.meta.url);
const SAMPLE_THREAD = '01a2694d-4df8-7723-9a5f-60beb52cad81', SAMPLE_CWD = '/home/user/project';
/** The sample's lines: a plain turn (its thread settings line before task_started through task_complete) and a /compact. */
const sample = readFileSync(SAMPLE, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
const range = (from, to) => sample.filter(row => row.ordinal >= from && row.ordinal <= to);
const TURN = range(218, 229), COMPACT = range(206, 217), META = sample[0];
const TURN_ID = '01a2694d-b19e-7a82-8ce2-2c3f467d7298', COMPACT_TURN = '01a2694d-adab-70e0-b6b0-06f586ba778b';
const firstLine = url => JSON.parse(readFileSync(url, 'utf8').split('\n')[0]);

/** A UUID v7-like id from two numbers (stable across runs). */
const id = (a, b) => { const h = n => n.toString(16).padStart(12, '0'); const x = h(a), y = h(b);
  return `01a26a${x.slice(-2)}-${x.slice(-6, -2).padStart(4, '0')}-7${y.slice(-3)}-8${y.slice(-6, -3)}-${(x + y).slice(-12)}`; };
/** Every string in `value` with each `from` → `to` replaced. */
const swap = (value, pairs) => JSON.parse(JSON.stringify(value), (key, item) => typeof item === 'string' ? pairs.reduce((text, [from, to]) => text.split(from).join(to), item) : item);

/** A PNG of noise about `bytes` long (stored, not compressed: noise stays its size), different for each `seed`. */
export function noisePng(bytes, seed = 7) {
  const width = 512, height = Math.max(1, Math.ceil(bytes / (width * 3 + 1)));
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let state = (seed * 2654435761) >>> 0 || 1;
  for (let i = 0; i < raw.length; i++) { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; state >>>= 0; raw[i] = i % (width * 3 + 1) === 0 ? 0 : state & 0xff; }
  const chunk = (type, data) => { const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); out.write(type, 4, 'ascii'); data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length); return out; };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw, { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}

export const bigPrompt = i => `问题 ${i}：请检查这一部分并说明结果。`.repeat(3);
export const bigReply = i => [`**回复 ${i}**`, '', `第 ${i} 轮的说明：改动的原因、做法和验证结果，见 \`src/a.ts:${i + 1}\`。`.repeat(3), '',
  '- 第一点：读取与显示一致', '- 第二点：翻页对齐到轮次起点', '', '```ts', `export const turn${i} = ${i};`, '```'].join('\n');

/**
 * Write the conversation under `codexHome`'s sessions/. `thread`: its id; `cwd`: its folder. Returns `{ files, thread,
 * fork?, shown }` (`shown`: the prompts Lectern shows of the newest thread, the fork when there is one, oldest first).
 */
export function writeBigHistory({ codexHome, thread, cwd, turns = 300, compactEvery = 0, imageEvery = 0, imageBytes = 2_000_000, rewindAt, fork = false, zst = false,
  start = Date.UTC(2026, 11, 1, 8), prompt: promptOf = bigPrompt, reply = bigReply }) {
  const day = new Date(start), dir = path.join(codexHome, 'sessions', String(day.getUTCFullYear()), String(day.getUTCMonth() + 1).padStart(2, '0'), String(day.getUTCDate()).padStart(2, '0'));
  mkdirSync(dir, { recursive: true });
  const stamp = ms => new Date(ms).toISOString().replace(/\.\d+Z$/, '').replace(/:/g, '-');
  const image = i => `data:image/png;base64,${noisePng(imageBytes, i + 1).toString('base64')}`;
  const base = [[SAMPLE_THREAD, thread], [SAMPLE_CWD, cwd]];
  /** One file's lines from `ordinal` on: its meta, then turns `from`…`to` (inclusive), each with its own ids and times. */
  const write = (name, meta, from, to, firstOrdinal, branch = 0, abandonAfter = Infinity) => {
    const lines = [JSON.stringify({ ...meta, ordinal: firstOrdinal })];
    let ordinal = firstOrdinal + 1, ends = [], bytes = Buffer.byteLength(lines[0]) + 1;
    for (let i = from; i <= to; i++) {
      const time = start + i * 60_000, turnId = id(i, branch * 100_000 + 1), compact = compactEvery > 0 && i > 0 && i % compactEvery === 0;
      const template = compact ? COMPACT : TURN;
      const pairs = [...base, [compact ? COMPACT_TURN : TURN_ID, turnId], ['resp_30', `resp_${branch}_${i}`], ['resp_29', `resp_${branch}_${i}`]];
      const prompt = i > abandonAfter ? index => `被回退的问题 ${index}` : promptOf;
      for (const [index, row] of template.entries()) {
        let out = swap(row, pairs);
        out = { ...out, ordinal: ordinal++, timestamp: new Date(time + index * 40).toISOString() };
        const p = out.payload;
        if (!compact && out.type === 'response_item' && p.type === 'message' && p.role === 'user') {
          p.content = imageEvery && i % imageEvery === 0
            ? [{ type: 'input_text', text: `<image name=[Image #1] path="/tmp/codex-clipboard-${i}.png">` }, { type: 'input_image', image_url: image(i) }, { type: 'input_text', text: '</image>' }, { type: 'input_text', text: `[Image #1] ${prompt(i)}` }]
            : [{ type: 'input_text', text: prompt(i) }];
        }
        if (!compact && p.type === 'item_completed' && p.item?.type === 'UserMessage') {
          p.item.id = id(i, branch * 100_000 + 2);
          p.item.content = imageEvery && i % imageEvery === 0
            ? [{ type: 'local_image', path: `/tmp/codex-clipboard-${i}.png` }, { type: 'text', text: `[Image #1] ${prompt(i)}`, text_elements: [{ byte_range: { start: 0, end: 10 }, placeholder: '[Image #1]' }] }]
            : [{ type: 'text', text: prompt(i), text_elements: [] }];
        }
        if (!compact && p.type === 'item_completed' && p.item?.type === 'AgentMessage') p.item.content = [{ type: 'Text', text: reply(i) }];
        if (!compact && out.type === 'response_item' && p.type === 'message' && p.role === 'assistant') p.content = [{ type: 'output_text', text: reply(i), annotations: [] }];
        if (!compact && p.type === 'task_complete') p.last_agent_message = reply(i);
        if (p.type === 'task_complete') { p.started_at = Math.floor(time / 1000); p.completed_at = Math.floor(time / 1000) + 2; p.duration_ms = 1500 + i; }
        if (p.type === 'item_completed') { p.started_at_ms = time + index * 40; p.completed_at_ms = time + index * 40 + 20; }
        const line = JSON.stringify(out);
        lines.push(line); bytes += Buffer.byteLength(line) + 1;
      }
      ends.push({ turn: i, ordinal, byte: bytes });
    }
    const text = lines.join('\n') + '\n', file = path.join(dir, name);
    writeFileSync(file, text);
    return { file, text, ends, nextOrdinal: ordinal };
  };
  const meta = swap(META, base);
  meta.payload.timestamp = new Date(start).toISOString(); meta.timestamp = meta.payload.timestamp;
  const firstName = `rollout-${stamp(start)}-${thread}.jsonl`;
  const shownTurns = [];
  const first = write(firstName, meta, 0, rewindAt !== undefined ? Math.min(turns - 1, rewindAt + 3) : turns - 1, 0, 0, rewindAt ?? Infinity);
  const files = [first.file];
  let tip = { rollout: thread, file: first };
  if (rewindAt !== undefined) {
    // Turns after rewindAt in the first file are the branch the rewind left; the history goes on in a file of its own.
    const end = first.ends.find(entry => entry.turn === rewindAt), rollout = id(9_999, 7);
    const rewindMeta = swap(firstLine(REWIND), base);
    rewindMeta.payload.history_base = { thread_id: thread, end_ordinal_exclusive: end.ordinal, end_byte_offset: end.byte };
    const name = `rollout-${stamp(start + turns * 60_000)}-${thread}_${rollout}.jsonl`;
    const second = write(name, rewindMeta, rewindAt + 1, turns - 1, end.ordinal, 1);
    files.push(second.file);
    tip = { rollout, file: second };
  }
  for (let i = 0; i < turns; i++) if (!(compactEvery > 0 && i > 0 && i % compactEvery === 0)) shownTurns.push(promptOf(i));
  let forkThread;
  if (fork) {
    forkThread = id(9_999, 9);
    const forkMeta = swap(firstLine(FORK), [...base, ['01a2694d-cc10-7ee3-9919-577ddba197a4', forkThread]]);
    Object.assign(forkMeta.payload, { forked_from_id: thread, forked_from_ordinal_exclusive: tip.file.nextOrdinal,
      history_base: { thread_id: tip.rollout, end_ordinal_exclusive: tip.file.nextOrdinal, end_byte_offset: Buffer.byteLength(tip.file.text) } });
    const name = `rollout-${stamp(start + (turns + 5) * 60_000)}-${forkThread}.jsonl`;
    const third = write(name, forkMeta, turns, turns + 2, tip.file.nextOrdinal, 2);
    files.push(third.file);
    for (let i = turns; i <= turns + 2; i++) if (!(compactEvery > 0 && i % compactEvery === 0)) shownTurns.push(promptOf(i));
  }
  if (zst) {
    writeFileSync(`${first.file}.zst`, zstdCompressSync(Buffer.from(first.text)));
    unlinkSync(first.file);
    files[0] = `${first.file}.zst`;
  }
  return { files, thread, fork: forkThread, shown: shownTurns };
}
