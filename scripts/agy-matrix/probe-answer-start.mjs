// node scripts/agy-matrix/probe-answer-start.mjs <output dir>   (a manual probe, not part of the tests)
// Can Antigravity CLI's screen tell, while a model response streams, whether it is the answer (no tool call: the turn
// ends with it) or a step of the work before it (the reply folds that work once the answer is there, MessageDisplay)?
// Real agy in an isolated HOME, the loopback fake gateway, a private tmux; no real model. Each prompt's frames (styled
// captures every 100 ms, with the transcript's line count and agy's agent_state) go to frames.json, a deduplicated
// plain view to frames.txt, and the transcript to process.transcript.jsonl (tests/fixtures/agy/ has a copy).
// Found with agy 1.5.28: no. A step's narration and an answer stream alike (two-column indented text under the prompt,
// same styles); the busy row shows the thought's title or "Generating…"/"Working…" for both; the tool row appears only
// once the whole response is in, at the moment agy writes the step to its transcript (an answer's line too comes the
// moment its last chunk shows). Gemini streams a function call after the text, so nothing can know earlier.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPrivateTmux } from '../fixtures/private-tmux.mjs';
import { startGateway } from './fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from './sandbox.mjs';

const out = process.argv[2];
if (!out) { console.log('usage: probe-answer-start.mjs <output dir>'); process.exit(2); }
const agy = findAgy();
if (!agy) { console.log('agy is not installed'); process.exit(1); }
mkdirSync(out, { recursive: true });
const t0 = Date.now(), log = line => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${line}`);
const slow = (tag, n, delay = 700) => Array.from({ length: n }, (_, i) => ({ text: `${tag}-${i} 这是第 ${i} 段。\n`, delay }));
const run = (command, summary, wait = 5000) => ({ name: 'run_command', args: { CommandLine: command, toolSummary: summary, WaitMsBeforeAsync: wait } });
const plans = {
  // Thinking, a slow narration and a command; then thinking and a slow answer.
  TOOLTURN: [{ chunks: [{ text: 'Planning the command first.', thought: true, delay: 300 }, ...slow('NARR', 4)], calls: [run('echo probe-ran', 'Probe command')] },
    { chunks: [{ text: 'Deciding what to say.', thought: true, delay: 300 }, ...slow('ANSWER', 5)] }],
  // A command with no narration, then narration and another command, then the answer.
  TWOCALLS: [{ calls: [run('echo one', 'First')] }, { chunks: slow('MID', 3), calls: [run('echo two', 'Second')] }, { chunks: slow('FINAL', 4) }],
  PLAIN: [{ chunks: slow('PLAIN', 3) }],
  // A goal: work and an answer that does not end it (agy's stop hook sends it back), more work, the answer that does.
  GOALTOOL: [{ text: 'Goal step one.', calls: [run('echo goal-one', 'Goal one')] }, { text: 'Not there yet.' },
    { text: 'Goal step two.', calls: [run('echo goal-two', 'Goal two')] }, { text: 'Goal reached. <!-- GOAL_COMPLETE -->' }],
  // Work, then the model call fails for good: agy's error ends the turn with no answer.
  ERRTURN: [{ text: 'About to fail.', calls: [run('echo before-error', 'Before error')] }, { status: 400, message: 'fake bad request' }],
  // Work stopped (Esc) while its command runs: no answer.
  CANCEL: [{ text: 'Starting a long command.', calls: [run('sleep 30', 'Long sleep', 60000)] }, { text: 'never' }],
};
const gateway = await startGateway({ plans });
const sandbox = agySandbox({ gatewayPort: gateway.port, root: mkdtempSync('/tmp/lag-') });
const folder = sandbox.folder('ws');
sandbox.trust([folder.path]);
const statusFile = join(sandbox.root, 'status.jsonl'), settings = join(sandbox.root, 'probe-settings.json');
writeFileSync(settings, JSON.stringify({ statusLine: { type: 'command', command: `(printf '%s ' "$(date +%s)"; tr -d '\\n'; echo) >> ${statusFile}` } }));
const tmux = createPrivateTmux(join(sandbox.root, 'tmux'), { env: { ...process.env, ...sandbox.env } });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const capture = (styled = false) => tmux.tmux('capture-pane', '-p', ...(styled ? ['-e'] : []), '-t', 'p');
const brain = join(sandbox.state, 'brain');
const transcript = () => {
  const id = existsSync(brain) ? readdirSync(brain).find(dir => existsSync(join(brain, dir, '.system_generated/logs/transcript.jsonl'))) : undefined;
  return id ? readFileSync(join(brain, id, '.system_generated/logs/transcript.jsonl'), 'utf8').trim().split('\n') : [];
};
const lastState = () => /"agent_state":"([^"]*)"/.exec((existsSync(statusFile) ? readFileSync(statusFile, 'utf8').trim().split('\n') : []).at(-1) ?? '')?.[1];
const frames = [];
const busy = text => /^[⠀-⣿] /mu.test(text);
/** Sends `prompt` and records frames until agy is idle with `done` on screen (or, with `stop`, Esc once it shows). */
async function turn(prompt, done, { stop, timeout = 90_000 } = {}) {
  log(`send ${prompt}`);
  tmux.tmux('send-keys', '-t', 'p', '-l', prompt); await sleep(300); tmux.tmux('send-keys', '-t', 'p', 'Enter');
  let last = '', idle = 0, stopped = false;
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(100)) {
    const styled = capture(true), plain = capture();
    if (styled !== last) { frames.push({ prompt, at: Date.now() - t0, lines: transcript().length, state: lastState(), styled }); last = styled; }
    if (stop && !stopped && plain.includes(stop)) { await sleep(1000); tmux.tmux('send-keys', '-t', 'p', 'Escape'); stopped = true; log('Esc'); }
    if (plain.includes(done) && !busy(plain)) { if (++idle > 15) return; } else idle = 0;
  }
  log(`${prompt}: no "${done}" in time`);
}
try {
  tmux.tmux('new-session', '-d', '-s', 'p', '-x', '110', '-y', '45', '-c', folder.path, `exec ${agy} --dangerously-skip-permissions --settings ${settings}`);
  for (let i = 0; i < 120 && !/^> /m.test(capture()); i++) await sleep(500);
  log('ready');
  await turn('TOOLTURN please', 'ANSWER-4');
  await turn('TWOCALLS please', 'FINAL-3');
  await turn('PLAIN please', 'PLAIN-2');
  await turn('/goal GOALTOOL finish', 'Goal reached.');
  await turn('ERRTURN please', 'fake bad request', { timeout: 150_000 });
  await turn('CANCEL please', 'Interrupted', { stop: 'sleep 30' });
} finally {
  writeFileSync(join(out, 'frames.json'), JSON.stringify(frames));
  writeFileSync(join(out, 'process.transcript.jsonl'), transcript().join('\n') + '\n');
  // A plain view of each change below the prompt (the busy row's shimmer aside).
  const strip = text => text.replace(/\x1b\[[0-9;:]*m/g, '');
  let previous = '';
  const view = frames.flatMap(frame => {
    const rows = frame.styled.split('\n').map(strip), word = frame.prompt.split(' ')[0];
    let start = -1;
    for (let i = rows.length - 1; i >= 0; i--) if (rows[i].startsWith(`> ${word}`)) { start = i; break; }
    const end = rows.findIndex((row, i) => i > start && /^─{20,}$/.test(row));
    const body = start < 0 ? [] : rows.slice(start + 1, end < 0 ? undefined : end).filter(row => row.trim()).map(row => row.replace(/^[⠀-⣿]/u, '@'));
    if (body.join('\n') === previous) return [];
    previous = body.join('\n');
    return [`--- ${word} +${frame.at}ms transcript lines=${frame.lines} agent_state=${frame.state}`, ...body.map(row => `   ${row}`)];
  });
  writeFileSync(join(out, 'frames.txt'), view.join('\n') + '\n');
  log(`frames ${frames.length}, transcript lines ${transcript().length}`);
  await stopAgyServer(tmux);
  tmux.cleanup();
  await gateway.close();
  rmSync(sandbox.root, { recursive: true, force: true });
}
