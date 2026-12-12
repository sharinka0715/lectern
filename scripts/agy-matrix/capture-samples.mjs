// node scripts/agy-matrix/capture-samples.mjs <out dir> [scenario ...]
// Captures the installed agy's screens (plain .txt and styled .ansi, a 120×40 pane, as tests/fixtures/agy/screens/)
// and transcripts at the moments the samples in tests/fixtures/agy/ show, to bring them to a new agy version: real
// agy in an isolated HOME (sandbox.mjs) against the loopback fake gateway, in a private tmux. No real model request;
// nothing reads the real ~/.gemini. The sandbox's folder reads as /home/user/project. Scenarios: basic (the
// conversation of basic.transcript.jsonl and its screens), trust, queue, background, subagent, steps, exit (commands
// that fail: exit-code.transcript.jsonl); all by default.
// Compare a capture with its sample (the unit tests pin what each shows) before replacing it. Its tmux server is a
// private one in the sandbox (TMUX and TMUX_PANE ignored), stopped at the end.
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPrivateTmux } from '../fixtures/private-tmux.mjs';
import { startGateway } from './fake-gateway.mjs';
import { agySandbox, askBeforeTools, findAgy, stopAgyServer } from './sandbox.mjs';

const out = path.resolve(process.argv[2] ?? 'test-results/agy-samples');
const chosen = process.argv.slice(3);
const all = ['basic', 'trust', 'queue', 'background', 'subagent', 'steps', 'exit'];
const scenarios = chosen.length ? chosen : all;
for (const name of scenarios) if (!all.includes(name)) throw new Error(`Unknown scenario ${name}; known: ${all.join(', ')}`);
const agy = findAgy();
if (!agy) { console.log('agy is not installed'); process.exit(1); }
mkdirSync(out, { recursive: true });
const started = Date.now();
const log = text => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${text}`);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const root = realpathSync(mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-agy-capture-')));
const project = path.join(root, 'project');
const read = file => ({ name: 'read_file', args: { Path: path.join(project, file) } });
const command = (line, summary, wait = 10000) => ({ name: 'run_command', args: { CommandLine: line, toolSummary: summary, WaitMsBeforeAsync: wait } });
const titles = ['Read the config', 'Map the modules', 'Write the parser', 'Add unit tests', 'Wire the command', 'Update the docs', 'Run the suite', 'Fix what fails', 'Summarize'];
const steps = (...status) => ({ name: 'update_steps', args: { steps: status.map((value, index) => ({ title: titles[index], status: value })) } });
const [P, I, D] = ['pending', 'in_progress', 'done'];
// Plan names (fake-gateway.mjs: the first whose name the prompt contains) are distinct words, none inside another.
const plans = {
  THINK: [{ chunks: [{ thought: true, text: 'Let me think about this carefully.' }, { text: '思考后的回答。', delay: 4000 }] }],
  SLOW: [{ chunks: [{ text: '第一行流式输出\n' }, { text: '第二行流式输出\n', delay: 6000 }, { text: '第三行流式输出\n', delay: 500 }, { text: '最后一行。', delay: 500 }] }],
  HOLD: [{ chunks: [{ text: '开始一个很慢的回复……\n' }, { text: 'never shown', delay: 120000 }] }],
  TOOL_RUN: [{ text: '我先运行一个命令。', calls: [command('echo hi-from-tool; sleep 4; touch made-by-tool.txt; echo bye', 'Say hi and make a file')] }, { text: '命令跑完了。' }],
  TOOL_WRITE: [{ calls: [{ name: 'write_file', args: { Path: path.join(project, 'hello.txt'), Content: 'hello from write_file\n' } }] }, { text: '文件写好了。' }],
  TOOL_EDIT: [{ calls: [{ name: 'edit_file', args: { Path: path.join(project, 'hello.txt'), Target: 'hello', Replacement: 'HELLO' } }] }, { text: '改好了。' }],
  MULTI: [{ text: '我同时读两个文件。' }],
  CHAIN: [{ calls: [read('hello.txt')] }, { text: '第一步读完，再读一次。', calls: [read('hello.txt')] }, { text: '链式调用结束。' }],
  STEPS: [{ calls: [{ name: 'update_steps', args: { steps: [{ title: 'Read the code', status: 'done' }, { title: 'Write the fix', status: 'in_progress' },
    { title: 'Run the tests', status: 'pending' }] } }] }, { text: '步骤已更新。' }],
  ASK: [{ calls: [{ name: 'ask_question', args: { questions: [{ question: 'Which color do you prefer?', options: ['(Recommended) Blue', 'Green', 'Red'] }] } }] }, { text: 'Got the answer.' }],
  LONGREPLY: [{ chunks: [{ text: 'Starting a slow reply.\n' }, { text: 'Slow reply done.', delay: 20000 }] }],
  fgtest: [{ text: 'BG first.', calls: [command('for i in $(seq 1 30); do echo bg $i; sleep 1; done', 'Background rows', 500)] },
    { text: 'Running it.', calls: [command('seq 1 60; for i in $(seq 1 12); do echo row $i; sleep 1; done', 'Foreground rows', 60000)] }, { text: 'Foreground done.' }],
  DELEGATE: [{ text: 'Delegating slowly.', calls: [{ name: 'invoke_subagent', args: { TypeName: 'self', Role: 'Slow Helper', Prompt: 'CHILDJOB go' } }] },
    { text: 'Main agent waits.' }],
  CHILDJOB: [{ chunks: [{ text: 'Child working.\n' }, { text: 'Child done.', delay: 25000 }] }],
  FAILRUN: [{ calls: [command('echo oops; exit 3', 'Fail on purpose')] }, { calls: [command('seq 1 2000; echo tail-line; exit 4', 'Fail after a long output')] },
    { text: 'Both failed.' }],
  PLANWORK: [
    { chunks: [{ text: 'Planning.' }], calls: [steps(I, P, P, P, P, P, P, P, P), command('sleep 5; echo first', 'first')] },
    { calls: [steps(D, I, P, P, P, P, P, P, P), command('sleep 3; echo second', 'second')] },
    { calls: [steps(D, D, D, D, D, D, D, D, D)] },
    { chunks: [{ text: 'All steps ' }, { text: 'finished.', delay: 1500 }] },
  ],
};
const gateway = await startGateway({ plans });
const sandbox = agySandbox({ gatewayPort: gateway.port, root });
mkdirSync(project, { recursive: true });
const untrusted = sandbox.folder('elsewhere').path;
sandbox.trust([project]);
const server = createPrivateTmux(path.join(root, 'tmux'), { env: { ...process.env, ...sandbox.env, TERM: 'xterm-256color' }, name: 'capture' });
const tmux = (...args) => server.tmux(...args);
process.on('SIGTERM', () => { try { server.kill(); } catch { /* gone */ } process.exit(143); });

/** The sandbox's paths as the samples' placeholder. */
const sanitize = text => text.replaceAll(project, '/home/user/project').replaceAll(sandbox.home, '/home/user').replaceAll(root, '/home/user');
let target = 'capture';
const capture = (styled = false) => tmux('capture-pane', '-p', ...(styled ? ['-e'] : []), '-t', target);
const keys = (...args) => tmux('send-keys', '-t', target, ...args);
async function type(text, enter = true) {
  keys('-l', text);
  await sleep(300);
  if (enter) keys('Enter');
}
async function paste(text) {
  const file = path.join(root, 'paste.txt');
  writeFileSync(file, text);
  tmux('load-buffer', '-b', 'capture', file);
  tmux('paste-buffer', '-p', '-d', '-b', 'capture', '-t', target);
  await sleep(500);
}
async function escapeTwice() { keys('Escape'); await sleep(120); keys('Escape'); await sleep(500); }
/** Waits until the screen passes `test`; returns it. */
async function until(test, what, timeout = 40000) {
  let screen = '';
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(150)) if (test(screen = capture())) return screen;
  throw new Error(`timed out waiting for ${what}\n${screen.split('\n').filter(line => line.trim()).slice(-15).join('\n')}`);
}
/** The screen now as sample `name` (both forms). */
function save(name) {
  writeFileSync(path.join(out, `${name}.txt`), sanitize(capture()));
  writeFileSync(path.join(out, `${name}.ansi`), sanitize(capture(true)));
  log(`saved ${name}`);
}
/** The last `rows` rows with something in them (the pane's rows below the box are blank until it fills). */
const tail = (screen, rows) => screen.replace(/\s+$/u, '').split('\n').slice(-rows).join('\n');
const idleBox = screen => /^>( |$)/m.test(tail(screen, 12)) && !/^[⠀-⣿]\s/mu.test(screen);
const dialogOpen = screen => /↑\/↓ Navigate/.test(screen);
async function start(name, cwd = project, ...args) {
  target = name;
  tmux('new-session', '-d', '-s', name, '-x', '120', '-y', '40', '-c', cwd, `exec ${agy} ${args.join(' ')}`);
  await until(screen => /^>/m.test(screen) || dialogOpen(screen), `${name}: agy's box`, 60000);
  await sleep(1500);
}
/** Sends `text` and answers each permission dialog with its first option (after saving the first as `dialogSample`). */
async function turn(text, done, { dialogSample, whileRunning } = {}) {
  await type(text);
  for (const end = Date.now() + 90000; Date.now() < end; await sleep(200)) {
    const screen = capture();
    if (dialogOpen(screen) && /Run this command\?|Create file|Edit file|Allow|permission/i.test(screen)) {
      await sleep(600);
      if (dialogSample) { save(dialogSample); dialogSample = undefined; }
      keys('Enter');
      await sleep(800);
      continue;
    }
    if (whileRunning && await whileRunning(screen)) whileRunning = undefined;
    if (done(screen)) return;
  }
  throw new Error(`${text}: no end\n${capture().split('\n').filter(line => line.trim()).slice(-15).join('\n')}`);
}
/** The transcript of the conversation whose first prompt is `prompt`: written to `name`, the sandbox's paths replaced. */
function saveTranscript(name, prompt) {
  const brain = path.join(sandbox.state, 'brain');
  const found = readdirSync(brain).map(id => path.join(brain, id, '.system_generated', 'logs', 'transcript.jsonl'))
    .filter(file => statSync(file, { throwIfNoEntry: false }) && readFileSync(file, 'utf8').includes(`<USER_REQUEST>\\n${prompt}`));
  if (found.length !== 1) throw new Error(`${found.length} transcripts start with ${prompt}`);
  writeFileSync(path.join(out, name), sanitize(readFileSync(found[0], 'utf8')));
  log(`saved ${name}`);
}

const run = {
  async basic() {
    await start('basic');
    save('idle-empty');
    await type('a draft message', false);
    await until(screen => /^> a draft message/m.test(screen), 'the draft');
    save('idle-draft');
    await escapeTwice();
    await paste('line one\nline two\n\nline four');
    await until(screen => /line four/.test(screen), 'the pasted lines');
    save('idle-draft-multiline');
    await escapeTwice();
    await until(screen => !/line four/.test(screen), 'an empty box');
    await askBeforeTools(tmux, target);
    await turn('hello there', screen => /REPLY to: hello there/.test(screen) && idleBox(screen));
    await sleep(1000);
    save('after-echo');
    let thought = false;
    await turn('THINK first', screen => /思考后的回答。/.test(screen) && idleBox(screen), { whileRunning: async screen => {
      if (thought || !/^[⠀-⣿]\s+Let me think/mu.test(screen)) return false;
      save('thinking'); thought = true; return true;
    } });
    await sleep(1000);
    save('after-think');
    await type('SLOW stream');
    await until(screen => /第一行流式输出/.test(screen) && /^[⠀-⣿]\s/mu.test(screen), 'the first streamed line');
    save('streaming');
    await type('queued while busy');
    await until(screen => /queued while busy/.test(tail(screen, 10)), 'the queued message');
    save('queued');
    await until(screen => /REPLY to: queued while busy/.test(screen) && idleBox(screen), 'the queued reply', 60000);
    await sleep(800);
    save('after-queue');
    await type('HOLD then stop');
    await until(screen => /开始一个很慢的回复/.test(screen), 'the held reply');
    await sleep(1500);
    save('holding');
    keys('Escape');
    await until(screen => idleBox(screen) && !/^[⠀-⣿]\s/mu.test(screen), 'the stop');
    await sleep(1500);
    save('interrupted');
    let running = false;
    await turn('TOOL_RUN cmd', screen => /命令跑完了。/.test(screen) && idleBox(screen), { dialogSample: 'permission-command', whileRunning: async screen => {
      if (running || !/Running command/.test(screen) || dialogOpen(screen)) return false;
      await sleep(1200); save('tool-running'); running = true; return true;
    } });
    await sleep(1000);
    save('after-tool');
    await turn('TOOL_WRITE file', screen => /文件写好了。/.test(screen) && idleBox(screen), { dialogSample: 'permission-create' });
    await turn('TOOL_EDIT file', screen => /改好了。/.test(screen) && idleBox(screen), { dialogSample: 'permission-edit' });
    await turn('MULTI reads', screen => /我同时读两个文件。/.test(screen) && idleBox(screen));
    await sleep(800);
    save('after-multi');
    await turn('CHAIN reads', screen => /链式调用结束。/.test(screen) && idleBox(screen));
    await sleep(800);
    save('after-chain');
    await turn('STEPS update', screen => /步骤已更新。/.test(screen) && idleBox(screen));
    await sleep(800);
    save('after-steps');
    await type('ASK me');
    await until(screen => /Which color do you prefer\?/.test(screen) && dialogOpen(screen), 'the question');
    await sleep(800);
    save('question');
    keys('Escape');
    await until(idleBox, 'the box after the question');
    await sleep(1000);
    await type('/fork', false);
    await until(screen => /tab Complete/.test(screen), 'the completion list');
    await sleep(500);
    save('completion');
    keys('C-u');
    await sleep(500);
    saveTranscript('basic.transcript.jsonl', 'hello there');
  },
  async trust() {
    await start('trust', untrusted);
    await until(screen => /trust/i.test(screen) && dialogOpen(screen), 'the trust dialog');
    await sleep(800);
    save('trust-dialog');
    keys('Down'); await sleep(300); keys('Enter');
    await sleep(1500);
  },
  async queue() {
    await start('queue');
    await type('LONGREPLY go');
    await until(screen => /Starting a slow reply/.test(screen), 'the slow reply');
    // As agy-withdraw.test.ts sends them: one of three lines (pasted), one longer than its row.
    await type('first queued');
    await sleep(700);
    await paste('second queued\nits second line\nits third line');
    keys('Enter');
    await sleep(700);
    await type(`third queued ${'long words '.repeat(16).trim()}`);
    await until(screen => /alt\+m/.test(screen) && /third queued/.test(screen), 'three queued');
    await sleep(800);
    save('queued-several');
    keys('M-m');
    await until(screen => /Sending to agent/.test(screen), 'sending the queue');
    await sleep(300);
    save('queued-sending');
    await until(screen => /REPLY to:/.test(screen) && idleBox(screen), 'the queue\'s reply', 60000);
  },
  async background() {
    await start('background');
    await askBeforeTools(tmux, target);
    let busy = false;
    await turn('fgtest please', screen => /Foreground done\./.test(screen) && idleBox(screen), { whileRunning: async screen => {
      if (busy || !/Running command\.\.\. 2s$/m.test(screen) || !/running$/m.test(tail(screen, 6))) return false;
      save('background-busy'); busy = true; return true;
    } });
    await sleep(1500);
    save('background-idle');
    saveTranscript('background-fg.transcript.jsonl', 'fgtest please');
  },
  async subagent() {
    await start('subagent');
    await turn('DELEGATE please', screen => /Main agent waits\./.test(screen) && idleBox(screen) && /Agent\(/.test(screen));
    await sleep(1000);
    save('subagent-running');
    await until(screen => !/Agent\(/.test(tail(screen, 8)), 'the subagent\'s end', 60000);
  },
  async exit() {
    await start('exit');
    await askBeforeTools(tmux, target);
    await turn('FAILRUN now', screen => /Both failed\./.test(screen) && idleBox(screen));
    await sleep(1000);
    saveTranscript('exit-code.transcript.jsonl', 'FAILRUN now');
  },
  async steps() {
    await start('steps');
    await askBeforeTools(tmux, target);
    let busy = false;
    await turn('PLANWORK please', screen => /All steps finished\./.test(screen) && idleBox(screen), { whileRunning: async screen => {
      if (busy || !/0\/9 steps · Running command\.\.\. 1s$/m.test(screen) || dialogOpen(screen)) return false;
      save('steps-busy'); busy = true; return true;
    } });
    await sleep(2500);
    save('steps-done');
  },
};

let failed = false;
try {
  log(`agy ${agy}, out ${out}`);
  for (const name of scenarios) {
    log(`scenario ${name}`);
    try { await run[name](); } catch (error) { failed = true; console.error(`scenario ${name} failed: ${error?.message ?? error}`); }
    try { tmux('kill-session', '-t', target); } catch { /* exited */ }
  }
  appendFileSync(path.join(out, 'requests.jsonl'), gateway.requests.map(request => JSON.stringify(request)).join('\n') + '\n');
} finally {
  await stopAgyServer(server);
  server.cleanup();
  await gateway.close();
  sandbox.remove();
  log('done');
}
process.exit(failed ? 1 : 0);
