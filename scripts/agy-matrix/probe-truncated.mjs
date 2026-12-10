// node scripts/agy-matrix/probe-truncated.mjs <output dir>  (then copy both files to tests/fixtures/agy/)
// Fixture: a real agy 1.5.27 turn (isolated HOME, private tmux, loopback fake gateway; no real model) whose reply text,
// thinking, a write_file argument and a command's output are all long enough for agy to cut them in its transcript.
// Writes truncated.transcript.jsonl and truncated.steps.json (idx, metadata and payload of each step, hex).
import { mkdtempSync, readdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
const W = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const { createPrivateTmux } = await import(`${W}/fixtures/private-tmux.mjs`);
const { startGateway } = await import(`${W}/agy-matrix/fake-gateway.mjs`);
const { agySandbox, findAgy, stopAgyServer } = await import(`${W}/agy-matrix/sandbox.mjs`);
const out = process.argv[2];
const t0 = Date.now(); const log = s => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${s}`);
const para = (tag, n) => Array.from({ length: n }, (_, i) => `第 ${tag}.${i} 段：这是一段用来测试长回复的中文文字，包含 **加粗**、\`代码\` 和 English words ${tag}-${i}.`).join('\n\n');
const reply = `${para('A', 30)}\n\nMIDDLE-SENTINEL-REPLY\n\n${para('B', 30)}`;
const thought = `${'Thinking about the plan step by step. '.repeat(70)}MIDDLE-SENTINEL-THOUGHT ${'More thinking follows here. '.repeat(70)}`;
const file = `${'line of the big file 文件内容\n'.repeat(110)}MIDDLE-SENTINEL-FILE\n${'another line of the file\n'.repeat(110)}`;
const plans = { LONGALL: [
  { chunks: [{ text: thought, thought: true }, { text: 'Writing the file and listing numbers.' }],
    calls: [{ name: 'write_file', args: { Path: '$WS/big.txt', Content: file, Overwrite: true } },
      { name: 'run_command', args: { CommandLine: 'seq 1 1200; echo MIDDLE-SENTINEL-OUTPUT; seq 1201 2400', toolSummary: 'Numbers', WaitMsBeforeAsync: 60000 } }] },
  { text: reply },
] };
const gw = await startGateway({ plans });
const box = agySandbox({ gatewayPort: gw.port, root: mkdtempSync('/tmp/lag-') });
const ws = box.folder('ws'); box.trust([ws.path]);
plans.LONGALL[0].calls[0].args.Path = join(ws.path, 'big.txt');
const tmux = createPrivateTmux(join(box.root, 'tmux'), { env: { ...process.env, ...box.env } });
tmux.tmux('new-session', '-d', '-s', 'p', '-x', '120', '-y', '40', '-c', ws.path, `exec ${findAgy()} --dangerously-skip-permissions`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const cap = () => tmux.tmux('capture-pane', '-p', '-t', 'p');
for (let i = 0; i < 60 && !/^> /m.test(cap()); i++) await sleep(500);
log('ready');
tmux.tmux('send-keys', '-t', 'p', '-l', 'LONGALL please'); await sleep(300); tmux.tmux('send-keys', '-t', 'p', 'Enter');
const brain = join(box.state, 'brain');
let transcript, conversation;
for (const end = Date.now() + 90_000; Date.now() < end; await sleep(500)) {
  conversation ??= existsSync(brain) ? readdirSync(brain).find(d => existsSync(join(brain, d, '.system_generated/logs/transcript.jsonl'))) : undefined;
  if (!conversation) continue;
  transcript = readFileSync(join(brain, conversation, '.system_generated/logs/transcript.jsonl'), 'utf8');
  if (transcript.includes('MIDDLE-SENTINEL') || /"step_index":4,/.test(transcript)) { if (/"step_index":4,.*PLANNER_RESPONSE/.test(transcript)) break; }
}
await sleep(1500);
transcript = readFileSync(join(brain, conversation, '.system_generated/logs/transcript.jsonl'), 'utf8');
const db = join(box.state, 'conversations', `${conversation}.db`);
const rows = JSON.parse(execFileSync('python3', ['-c', `import json, sqlite3, sys
c = sqlite3.connect(sys.argv[1])
import json as _
print(json.dumps([{'idx': i, 'm': m.hex() if m else '', 'p': p.hex() if p and i in json.loads(sys.argv[2]) else ''} for i, m, p in c.execute('select idx, metadata, step_payload from steps order by idx')]))`, db, JSON.stringify(transcript.trim().split('\n').map(l => JSON.parse(l)).filter(s => s.truncated_fields).map(s => s.step_index))]).toString());
writeFileSync(join(out, 'truncated.transcript.jsonl'), transcript);
writeFileSync(join(out, 'truncated.steps.json'), JSON.stringify(rows) + '\n');
log(`conversation ${conversation}; lines ${transcript.trim().split('\n').length}; rows ${rows.length}`);
for (const line of transcript.trim().split('\n')) { const s = JSON.parse(line); log(`step ${s.step_index} ${s.type} ${s.status} truncated=${JSON.stringify(s.truncated_fields ?? null)} content=${(s.content ?? '').length}`); }
await stopAgyServer(tmux); tmux.cleanup(); gw.server?.close?.(); gw.close?.();
process.exit(0);
