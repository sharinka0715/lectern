// node scripts/cc-matrix/probe-background-count.mjs --versions 2.1.332,2.1.337,2.1.341 --output <dir> [--phases a,b,…]
// What Claude Code's turn_duration `pendingBackgroundAgentCount` counts, and how a subagent waiting on its own
// background work is recorded, in the matrix sandbox: the records written at each turn end while background
// subagents run, end, are stopped, wait on their own background shells or subagent, and after the session is
// resumed. Writes, per version, stages.json (each stage: how many records the main transcript and each
// subagent's had, the turn_duration records so far, every meta file's state fields, the notifications, the
// screen; and W's state every 200 ms after each of its shells ends), the main transcript and the subagent
// files, with sandbox paths replaced. tests/fixtures/background-count-<version> are these, trimmed
// (tests/helpers/background-count.ts). Phases (all by default, in this order):
//   earlier    two subagents launched (A, B), then a second turn while they run
//   between    A reports between turns
//   burst      two more (C, D) launched, then both report at once
//   interim    W starts two background shells, reports while they run, again when the first ends (the
//              second still runs) and once more when the second ends
//   taskstop   S launched and stopped by the main agent with TaskStop
//   nested     N launches a background subagent NN of its own (subagents are offered Agent) and ends its
//              turn while NN runs; then NN reports
//   uistop     U launched, then every background subagent stopped from the terminal (ctrl+x ctrl+k; the
//              first press already stops them); E launched afterwards to run through the phases below
//   interrupt  a reply stopped with Esc while E runs (no turn_duration)
//   bang       a `!` command while E runs (the model answers its output; a turn_duration follows)
//   resume     the process ends while E runs; the session resumed and asked once more
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureVersion } from './install.mjs';
import { startFakeApi } from './fake-api.mjs';
import { createSandbox } from './sandbox.mjs';

const args = process.argv.slice(2);
const option = name => args[args.indexOf(name) + 1];
const versions = (args.includes('--versions') ? option('--versions') : '2.1.332,2.1.337,2.1.341').split(',');
const output = path.resolve(args.includes('--output') ? option('--output') : 'test-results/cc-background-count');
const ALL = ['earlier', 'between', 'burst', 'interim', 'taskstop', 'nested', 'uistop', 'interrupt', 'bang', 'resume'];
const phases = new Set(args.includes('--phases') ? option('--phases').split(',') : ALL);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const call = (name, input) => ({ type: 'tool_use', name, input });
const agent = (letter, prompt) => call('Agent', { description: `Count helper ${letter}`, prompt: `${prompt} ccm:bgc-${letter.toLowerCase()}`, subagent_type: 'general-purpose', run_in_background: true });
const started = Date.now(), log = text => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${text}`);
const used = messages => messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(b => b.type === 'tool_use') : []);
const agentIdIn = messages => [...JSON.stringify(messages).matchAll(/agentId: ([A-Za-z0-9_-]+)/g)].map(m => m[1]).at(-1);

for (const version of versions) {
  const dir = path.join(output, version);
  await mkdir(dir, { recursive: true });
  const binary = await ensureVersion(version, { log });
  const api = await startFakeApi();
  // Main prompts: step 0 acts, later steps (tool results, notification turns) answer with text.
  const reply = name => ({ step }) => ({ text: `Main ${name} step ${step} (bgc-${name}-${step}).` });
  const main = (name, first) => api.script(`bgc-${name}`, context => context.step === 0 ? first(context) : reply(name)(context));
  main('p1', () => ({ blocks: [agent('A', 'Wait for A'), agent('B', 'Wait for B')] }));
  main('p2', () => ({ text: 'Second turn while A and B run (bgc-p2-0).' }));
  main('p3', () => ({ blocks: [agent('C', 'Wait for C'), agent('D', 'Wait for D')] }));
  main('p4', () => ({ blocks: [agent('W', 'Start a shell and report')] }));
  let stopTarget;
  api.script('bgc-p5', async ({ step, messages, body }) => {
    const offered = (body.tools ?? []).map(tool => tool.name), calls = used(messages);
    if (step === 0) return { blocks: [agent('S', 'Wait until stopped')] };
    stopTarget ??= agentIdIn(messages);
    if (calls.some(b => b.name === 'TaskStop')) return { text: `Main p5 step ${step} (bgc-p5-${step}).` };
    if (!offered.includes('TaskStop') && offered.includes('ToolSearch') && !calls.some(b => b.name === 'ToolSearch'))
      return { blocks: [call('ToolSearch', { query: 'select:TaskStop', max_results: 1 })] };
    for (let i = 0; i < 100 && !api.waiting('s'); i++) await delay(300);
    return { blocks: [call('TaskStop', { task_id: stopTarget })] };
  });
  main('p6', () => ({ blocks: [agent('N', 'Start a helper of your own')] }));
  main('p7', () => ({ blocks: [agent('U', 'Wait until stopped from the terminal')] }));
  // Streams slowly: stopped once its text shows, the prompt stays (marked interrupted).
  api.script('bgc-p8', () => ({ text: `Streaming slowly ${'word '.repeat(150)}(bgc-p8-0).`, chunk: 6, delayMs: 250 }));
  main('p9', () => ({ text: 'After the resume (bgc-p9-0).' }));
  main('p10', () => ({ blocks: [agent('E', 'Wait for E')] }));
  // Subagents.
  for (const letter of ['a', 'b', 'c', 'd', 's', 'u', 'nn', 'e']) {
    const gate = letter === 'c' || letter === 'd' ? 'cd' : letter;
    api.script(`bgc-${letter}`, () => ({ gate, gateTimeoutMs: 600_000, text: `Helper ${letter} report (bgc-${letter}-report).` }));
  }
  const wait = n => call('Bash', { command: `until test -f release-w${n}; do sleep 0.2; done; echo w-shell-${n}-done`, description: `Count helper W shell ${n}`, run_in_background: true });
  // Resumed by a shell's notice, it takes 4 s to answer (a gate never opened): its state while it works again.
  api.script('bgc-w', ({ step }) => step === 0 ? { blocks: [wait(1), wait(2)] }
    : step === 1 ? { text: `Helper w step ${step} (bgc-w-${step}).` } : { gate: 'w-wake', gateTimeoutMs: 4000, text: `Helper w step ${step} (bgc-w-${step}).` });
  let nestedOffered;
  api.script('bgc-n', ({ step, body }) => {
    nestedOffered ??= (body.tools ?? []).map(tool => tool.name).includes('Agent');
    if (step === 0 && nestedOffered) return { blocks: [agent('NN', 'Wait for NN')] };
    return { text: `Helper n step ${step} (bgc-n-${step}).` };
  });

  const sandbox = await createSandbox({ version, binary, api, label: `${version}-bgcount` });
  const sid = randomUUID();
  const clean = value => value.replaceAll(sandbox.root, '/tmp/ccm-sandbox').replaceAll(process.env.TMPDIR || '/tmp', '/tmp');
  let pane;
  const screen = () => pane ? clean(sandbox.tmux('capture-pane', '-p', '-J', '-t', pane)) : '';
  const sessionDir = async () => {
    const projects = path.join(sandbox.config, 'projects');
    for (const name of await readdir(projects).catch(() => [])) {
      const candidate = path.join(projects, name, sid);
      if ((await readdir(candidate).catch(() => null)) !== null) return candidate;
    }
  };
  const projectDir = async () => {
    const projects = path.join(sandbox.config, 'projects');
    for (const name of await readdir(projects).catch(() => [])) if ((await readdir(path.join(projects, name))).includes(`${sid}.jsonl`)) return path.join(projects, name);
  };
  const mainText = async () => clean(await readFile(path.join(await projectDir() ?? '/x', sid + '.jsonl'), 'utf8').catch(() => ''));
  const records = async () => (await mainText()).split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return {}; } });
  const subagentFiles = async () => {
    const folder = path.join(await sessionDir() ?? '/nonexistent', 'subagents');
    const names = (await readdir(folder).catch(() => [])).sort();
    return Object.fromEntries(await Promise.all(names.map(async name => [name, clean(await readFile(path.join(folder, name), 'utf8'))])));
  };
  const durations = rows => rows.filter(r => r.type === 'system' && r.subtype === 'turn_duration')
    .map(r => ({ at: r.timestamp, agents: r.pendingBackgroundAgentCount ?? 0, workflows: r.pendingWorkflowCount ?? 0, ms: r.durationMs }));
  const META = ['finished', 'revivedAt', 'stoppedByUser', 'requestShape', 'spawnDepth', 'parentAgentId', 'toolUseId'];
  // Each subagent's meta fields, and when its transcript ends with the native interruption (a stop).
  const metas = files => Object.fromEntries(Object.entries(files).filter(([n]) => n.endsWith('.meta.json')).map(([n, text]) => {
    const meta = JSON.parse(text), id = n.replace(/^agent-|\.meta\.json$/g, '');
    const last = (files[`agent-${id}.jsonl`] ?? '').split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return {}; } })
      .filter(r => r.type === 'user' || r.type === 'assistant').at(-1);
    const interruptedAt = /^\[Request interrupted by user/.test(JSON.stringify(last?.message?.content ?? '').replace(/^\[?\{?"(?:type":"text","text":")?/, '')) ? last.timestamp : undefined;
    return [id, { description: meta.description, ...Object.fromEntries(META.filter(k => meta[k] !== undefined).map(k => [k, meta[k]])), ...(interruptedAt && { interruptedAt }),
      keys: Object.keys(meta).sort().join(',') }];
  }));
  const lines = files => Object.fromEntries(Object.entries(files).filter(([n]) => n.endsWith('.jsonl')).map(([n, text]) => [n.slice(6, -6), text.split('\n').filter(Boolean).length]));
  // A subagent's state every 200 ms for a while: its meta file, its transcript's length, the main transcript's.
  const timeline = [];
  async function follow(label, letter, ms) {
    for (const end = Date.now() + ms; Date.now() < end; await delay(200)) {
      const files = await subagentFiles(), rows = await records();
      const [id, meta] = Object.entries(metas(files)).find(([, m]) => m.description === `Count helper ${letter}`) ?? [];
      const entry = { label, ms: Date.now() - started, records: rows.length, lines: id ? lines(files)[id] : 0, meta: meta && { ...meta, description: undefined } };
      const last = timeline.at(-1);
      if (!last || JSON.stringify({ ...last, ms: 0 }) !== JSON.stringify({ ...entry, ms: 0 })) timeline.push(entry);
    }
  }
  const notices = rows => rows.flatMap(r => {
    const text = JSON.stringify(r.content ?? r.message?.content ?? r.attachment?.prompt ?? '');
    return [...text.matchAll(/<task-id>([^<]*)<\/task-id>[\s\S]*?<status>([^<]*)<\/status>[\s\S]*?<summary>([^<]*)<\/summary>/g)]
      .map(m => ({ at: r.timestamp, type: r.type, op: r.operation, task: m[1], status: m[2], summary: m[3].slice(0, 120) }));
  });
  const stages = [];
  async function stage(name, ready, ms = 90_000) {
    log(`${version}: waiting for ${name}`);
    for (const end = Date.now() + ms; Date.now() < end; await delay(250)) {
      const rows = await records(), files = await subagentFiles();
      if (!await ready({ rows, files, plain: screen(), turns: durations(rows) })) continue;
      stages.push({ name, records: rows.length, lines: lines(files), turnDurations: durations(rows), metas: metas(files), notices: notices(rows), screen: screen().split('\n').slice(-14).join('\n') });
      log(`${version}: ${name} ${JSON.stringify(durations(rows).at(-1))}`);
      return stages.at(-1);
    }
    throw new Error(`Timed out waiting for ${name}\n${screen().slice(-1500)}`);
  }
  const idle = plain => /^❯\s*$/m.test(plain) && !/esc to interrupt/i.test(plain.split('\n').slice(-10).join('\n'));
  const say = async text => { sandbox.tmux('send-keys', '-t', pane, '-l', text); await delay(300); sandbox.tmux('send-keys', '-t', pane, 'Enter'); };
  const keys = async (...list) => { for (const key of list) { sandbox.tmux('send-keys', '-t', pane, key); await delay(600); } };
  const answered = token => ({ rows, plain }) => idle(plain) && rows.some(r => r.type === 'assistant' && JSON.stringify(r.message?.content ?? '').includes(token));
  const moreTurns = n => ({ turns, plain }) => turns.length >= n && idle(plain);
  const launch = async extra => {
    const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
    const command = 'exec ' + [path.join(sandbox.home, '.local', 'bin', 'claude'), ...extra].map(quote).join(' ');
    sandbox.tmux('new-session', '-d', '-s', 'lectern-bgcount', '-x', '140', '-y', '50', '-c', sandbox.work, command);
    pane = sandbox.panes()[0];
    assert.ok(pane);
    await stage('input ready', ({ plain }) => idle(plain));
  };
  try {
    const settings = { permissions: { disableAutoMode: 'disable', allow: ['Bash', 'Agent', 'ToolSearch', 'TaskStop', 'KillShell'] } };
    await mkdir(path.join(sandbox.work, '.claude'));
    await writeFile(path.join(sandbox.work, '.claude', 'settings.json'), JSON.stringify(settings));
    await launch(['--session-id', sid]);
    let turns = 0;
    const turnEnds = async name => { turns = (await stage(name, moreTurns(turns + 1))).turnDurations.length; };
    // A prompt, and the end of its turn: a turn_duration written after it was sent.
    const ask = async (text, name) => { turns = durations(await records()).length; await say(text); await turnEnds(name); };
    await ask('Launch A and B ccm:bgc-p1', 'earlier: A and B launched');
    await ask('A second turn ccm:bgc-p2', 'earlier: second turn while A and B run');
    if (phases.has('between')) {
      turns = durations(await records()).length;
      api.release('a');
      await turnEnds('between: A reported');
    }
    if (phases.has('burst')) {
      await ask('Launch C and D ccm:bgc-p3', 'burst: C and D launched');
      api.release('cd');
      await stage('burst: both reported', ({ rows, plain, turns: list }) => idle(plain) && list.length > turns && notices(rows).filter(n => /Count helper [CD]/.test(n.summary) && n.type === 'user').length >= 2
        || notices(rows).filter(n => /Count helper [CD]/.test(n.summary)).length >= 2 && list.length >= turns + 2 && idle(plain));
      await delay(4000);
      turns = (await stage('burst: settled', () => true)).turnDurations.length;
    }
    if (phases.has('interim')) {
      await ask('Launch W ccm:bgc-p4', 'interim: W launched');
      await stage('interim: W reported with its shell running', ({ rows, plain }) => idle(plain) && notices(rows).some(n => /Count helper W/.test(n.summary)), 60_000);
      await delay(4000);
      turns = (await stage('interim: settled', () => true)).turnDurations.length;
      // Each report is enqueued, then delivered (or taken into a running turn): count either.
      const reports = rows => { const list = notices(rows).filter(n => /Count helper W\\?"/.test(n.summary));
        return Math.max(list.filter(n => n.op === 'enqueue').length, list.filter(n => n.type !== 'queue-operation').length); };
      await writeFile(path.join(sandbox.work, 'release-w1'), '');
      await follow('w1 released', 'W', 8000);
      await stage('interim: W notified again', ({ rows }) => reports(rows) >= 2, 60_000).catch(error => log(error.message.split('\n')[0]));
      await delay(5000);
      turns = (await stage('interim: settled again', () => true)).turnDurations.length;
      await writeFile(path.join(sandbox.work, 'release-w2'), '');
      await follow('w2 released', 'W', 8000);
      await stage('interim: W notified a third time', ({ rows }) => reports(rows) >= 3, 60_000).catch(error => log(error.message.split('\n')[0]));
      await delay(5000);
      turns = (await stage('interim: final', () => true)).turnDurations.length;
    }
    if (phases.has('taskstop')) {
      await say('Launch and stop S ccm:bgc-p5');
      await stage('taskstop: S stopped', answered('bgc-p5-'), 120_000);
      await delay(4000);
      turns = (await stage('taskstop: settled', () => true)).turnDurations.length;
    }
    if (phases.has('nested')) {
      await ask('Launch N ccm:bgc-p6', 'nested: N launched');
      // N's turn ends while NN runs: Claude Code holds N's report until NN is done.
      await delay(4000);
      turns = (await stage('nested: settled', () => true)).turnDurations.length;
      log(`${version}: subagents offered Agent: ${nestedOffered}`);
      if (nestedOffered) {
        api.release('nn');
        await stage('nested: NN and then N reported', ({ rows, plain }) => idle(plain) && notices(rows).some(n => /Count helper N\\?"/.test(n.summary)), 60_000)
          .catch(error => log(error.message.split('\n')[0]));
        await delay(4000);
        turns = (await stage('nested: done', () => true)).turnDurations.length;
      }
    }
    if (phases.has('uistop')) {
      await ask('Launch U ccm:bgc-p7', 'uistop: U launched');
      // chat:killAgents (ctrl+x ctrl+k), pressed twice: Claude Code stops every background subagent.
      const chord = async () => { sandbox.tmux('send-keys', '-t', pane, 'C-x'); await delay(150); sandbox.tmux('send-keys', '-t', pane, 'C-k'); await delay(800); };
      await chord();
      await stage('uistop: asked once', () => true);
      await chord();
      await delay(4000);
      turns = (await stage('uistop: settled', () => true)).turnDurations.length;
      await ask('Launch E ccm:bgc-p10', 'uistop: E launched');
    }
    if (phases.has('interrupt')) {
      await say('A reply to stop ccm:bgc-p8');
      await stage('interrupt: reply streaming', ({ plain }) => plain.includes('Streaming slowly'));
      await keys('Escape');
      await delay(3000);
      turns = (await stage('interrupt: stopped', ({ plain }) => idle(plain))).turnDurations.length;
    }
    if (phases.has('bang')) {
      sandbox.tmux('send-keys', '-t', pane, '-l', '!');
      await delay(500);
      await say('echo bgc-bang-output');
      turns = (await stage('bang: command ran', ({ rows, plain }) => idle(plain) && rows.some(r => r.type === 'user' && JSON.stringify(r.message?.content ?? '').includes('<bash-stdout>bgc-bang-output')))).turnDurations.length;
    }
    if (phases.has('resume')) {
      sandbox.tmux('kill-session', '-t', 'lectern-bgcount');
      await delay(3000);
      await stage('resume: process ended', () => true);
      await launch(['--resume', sid]);
      await delay(3000);
      await stage('resume: resumed', () => true);
      await ask('After resuming ccm:bgc-p9', 'resume: asked once more');
      await delay(4000);
      await stage('resume: settled', () => true);
    }
    assert.deepEqual(api.external, []);
  } finally {
    try {
      await writeFile(path.join(dir, 'stages.json'), JSON.stringify({ version, nestedOffered, stages, timeline }, null, 2) + '\n');
      await writeFile(path.join(dir, 'session.jsonl'), await mainText());
      for (const [name, text] of Object.entries(await subagentFiles())) await writeFile(path.join(dir, name), text);
    } finally {
      for (const gate of ['a', 'b', 'cd', 's', 'u', 'nn', 'e', 'p8']) api.release(gate);
      await sandbox.close();
      await api.close();
    }
  }
}
// Held requests leave their gate timers behind (fake-api.mjs): end here rather than wait for them.
process.exit(0);
