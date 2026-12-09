// node scripts/cc-matrix/probe-subagent-shells.mjs --versions 2.1.300,2.1.340 --output <dir>
// Background shells a subagent starts, in the matrix sandbox: what its own transcript records of
// their start and end, where their output goes, and the native session state while one outlives
// the subagent's turn. The subagent starts four background commands: one waits for a file and keeps
// running after the subagent has reported, two end together while it waits for the model, and it
// stops the last with TaskStop. Writes, per version, the main and subagent transcripts, the meta
// file and stages.json (the native session state and the task output file names at each stage),
// with sandbox paths replaced; tests/fixtures/subagent-shells-<version> are these, trimmed to the
// records about tasks.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureVersion } from './install.mjs';
import { startFakeApi } from './fake-api.mjs';
import { createSandbox } from './sandbox.mjs';

const args = process.argv.slice(2);
const option = name => args[args.indexOf(name) + 1];
const versions = (args.includes('--versions') ? option('--versions') : '2.1.300,2.1.340').split(',');
const output = path.resolve(args.includes('--output') ? option('--output') : 'test-results/cc-subagent-shells');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const call = (name, input) => ({ type: 'tool_use', name, input });
const bash = (command, description) => call('Bash', { command, description, run_in_background: true });
const started = Date.now(), log = text => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${text}`);

for (const version of versions) {
  const dir = path.join(output, version);
  await mkdir(dir, { recursive: true });
  const binary = await ensureVersion(version, { log });
  const api = await startFakeApi();
  api.script('ss-main', ({ step }) => step === 0
    ? { blocks: [call('Agent', { description: 'Shell helper', prompt: 'Start four commands ccm:ss-child', subagent_type: 'general-purpose', run_in_background: true })] }
    : { text: `Main step ${step} (ss-main-${step}).` });
  // Four commands: a long one, two short ones ending together while the subagent waits for the model
  // (their notices may be joined), and one the subagent stops itself (TaskStop, or KillShell where offered).
  let reported = false;
  api.script('ss-child', ({ step, messages, body }) => {
    const offered = (body.tools ?? []).map(tool => tool.name);
    const calls = messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(b => b.type === 'tool_use') : []);
    const called = name => calls.some(b => b.name === name);
    if (step === 0) return { blocks: [bash('echo ss-long-start; until test -f release-long; do sleep 0.2; done; echo ss-long-done', 'Long helper command'),
      bash('echo ss-short-a; sleep 1; echo ss-short-a-done', 'Short helper command A'), bash('echo ss-short-b; sleep 1; echo ss-short-b-done', 'Short helper command B'),
      bash('echo ss-kill-start; sleep 600', 'Stopped helper command')] };
    if (!called('TaskStop') && !called('KillShell')) {
      const launch = calls.find(b => b.name === 'Bash' && b.input?.description === 'Stopped helper command');
      const result = messages.flatMap(m => Array.isArray(m.content) ? m.content : []).find(b => b.type === 'tool_result' && b.tool_use_id === launch?.id);
      const task = /with ID: ([A-Za-z0-9_-]+)/.exec(JSON.stringify(result?.content ?? ''))?.[1];
      if (task && offered.includes('TaskStop')) return { blocks: [call('TaskStop', { task_id: task })] };
      if (task && offered.includes('KillShell')) return { blocks: [call('KillShell', { shell_id: task })] };
      if (task && offered.includes('ToolSearch') && !called('ToolSearch')) return { blocks: [call('ToolSearch', { query: 'select:TaskStop', max_results: 1 })] };
    }
    if (!reported) { reported = true; return { gate: 'ss-child', text: 'Child report (ss-child-report).' }; }
    return { text: `Child step ${step} (ss-child-${step}).` };
  });
  const sandbox = await createSandbox({ version, binary, api, label: `${version}-subshells` });
  const sid = randomUUID();
  const clean = value => value.replaceAll(sandbox.root, '/tmp/ccm-sandbox').replaceAll(process.env.TMPDIR || '/tmp', '/tmp');
  let pane;
  const screen = () => clean(sandbox.tmux('capture-pane', '-p', '-J', '-t', pane));
  const sessionDir = async () => {
    const projects = path.join(sandbox.config, 'projects');
    for (const name of await readdir(projects).catch(() => [])) {
      const candidate = path.join(projects, name, sid);
      if ((await readdir(candidate).catch(() => null)) !== null) return candidate;
    }
  };
  const subagentFiles = async () => {
    const folder = path.join(await sessionDir() ?? '/nonexistent', 'subagents');
    const names = (await readdir(folder).catch(() => [])).sort();
    return Object.fromEntries(await Promise.all(names.map(async name => [name, clean(await readFile(path.join(folder, name), 'utf8'))])));
  };
  const mainJsonl = async () => clean(await readFile(path.join(path.dirname(await sessionDir() ?? '/x'), sid + '.jsonl'), 'utf8').catch(() => ''));
  const nativeStates = async () => {
    const folder = path.join(sandbox.config, 'sessions'), states = [];
    for (const name of await readdir(folder).catch(() => [])) {
      try { const record = JSON.parse(await readFile(path.join(folder, name), 'utf8')); if (record.sessionId === sid) states.push({ status: record.status ?? null, keys: Object.keys(record).sort() }); } catch {}
    }
    return states;
  };
  // The task output folders below the temporary root: names only.
  const outputs = async () => {
    const root = path.join(process.env.TMPDIR || '/tmp', `claude-${process.getuid()}`), found = [];
    for (const slug of await readdir(root).catch(() => [])) {
      const tasks = path.join(root, slug, sid, 'tasks');
      for (const name of await readdir(tasks).catch(() => [])) found.push(`<tmp>/claude-<uid>/<slug>/<session>/tasks/${name}`);
    }
    return found;
  };
  const stages = [];
  async function stage(name, ready, ms = 60_000) {
    log(`${version}: waiting for ${name}`);
    for (const end = Date.now() + ms; Date.now() < end; await delay(200)) {
      const files = await subagentFiles(), main = await mainJsonl();
      if (!await ready({ files, main, plain: screen() })) continue;
      stages.push({ name, native: await nativeStates(), outputs: await outputs(), subagentLines: Object.fromEntries(Object.entries(files).map(([n, t]) => [n, t.split('\n').length - 1])) });
      log(`${version}: ${name} ${JSON.stringify(stages.at(-1).native)}`);
      return;
    }
    throw new Error(`Timed out waiting for ${name}\n${screen().slice(-1500)}`);
  }
  const agentText = files => Object.entries(files).filter(([n]) => n.endsWith('.jsonl')).map(([, t]) => t).join('\n');
  try {
    const settings = { permissions: { disableAutoMode: 'disable', allow: ['Bash', 'Agent', 'ToolSearch', 'TaskStop', 'KillShell'] } };
    await mkdir(path.join(sandbox.work, '.claude'));
    await writeFile(path.join(sandbox.work, '.claude', 'settings.json'), JSON.stringify(settings));
    const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
    const command = 'exec ' + [path.join(sandbox.home, '.local', 'bin', 'claude'), '--session-id', sid].map(quote).join(' ');
    sandbox.tmux('new-session', '-d', '-s', 'lectern-subshells', '-x', '120', '-y', '50', '-c', sandbox.work, command);
    pane = sandbox.panes()[0];
    assert.ok(pane);
    await stage('input ready', ({ plain }) => /^❯\s*$/m.test(plain) || /^>\s*$/m.test(plain));
    sandbox.tmux('send-keys', '-t', pane, '-l', 'Start a shell helper ccm:ss-main');
    await delay(300);
    sandbox.tmux('send-keys', '-t', pane, 'Enter');
    await stage('subagent held after starting its commands', () => api.waiting('ss-child') >= 1);
    await delay(3000);
    await stage('short commands ended while the subagent waits', () => true);
    api.release('ss-child');
    await stage('subagent reported, long command still runs', ({ main }) => main.includes('ss-main-') && /ss-child-report/.test(main));
    await delay(3000);
    await stage('settled with the long command running', () => true);
    await writeFile(path.join(sandbox.work, 'release-long'), '');
    // Its notice in the subagent's transcript (the summary, JSON-escaped).
    await stage('long command notified', ({ files }) => agentText(files).includes('Background command \\"Long helper command\\" completed'), 30_000)
      .catch(error => log(String(error.message).split('\n')[0]));
    await delay(3000);
    await stage('final', () => true);
    assert.deepEqual(api.external, []);
  } finally {
    try {
      await writeFile(path.join(dir, 'stages.json'), JSON.stringify({ version, stages, screen: pane ? screen() : '' }, null, 2) + '\n');
      await writeFile(path.join(dir, 'session.jsonl'), await mainJsonl());
      for (const [name, text] of Object.entries(await subagentFiles())) await writeFile(path.join(dir, name), text);
    } finally {
      await sandbox.close();
      await api.close();
    }
  }
}
