// Lectern ends the sandbox groups of a Codex pane's commands that outlive it (src/codex/sandbox-reap.ts): stand-ins for
// codex-linux-sandbox (a copy of sleep run by that name) in a group of their own below a "pane" process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { codexReapScript, codexSandboxGroupsScript, parseCodexSandboxGroups } from '../src/codex/sandbox-reap';
import { quoteShell as q } from '../src/backend/transport';

const sleepBin = process.platform === 'linux' ? (spawnSync('/bin/sh', ['-c', 'command -v sleep'], { encoding: 'utf8' }).stdout ?? '').trim() : '';
const skip = process.platform !== 'linux' || !sleepBin ? 'Linux' : false;
const sh = (script: string) => spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8' }).stdout;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (done: () => boolean, what: string) => {
  for (const end = Date.now() + 5000; !done(); await new Promise(resolve => setTimeout(resolve, 50))) if (Date.now() > end) throw new Error(`Timed out: ${what}`);
};

test('codex sandbox reap: a sandbox group its pane left behind ends; a server in a session of its own stays', { skip, timeout: 30_000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lectern-reap-'));
  const helper = path.join(dir, 'codex-linux-sandbox'), server = path.join(dir, 'kept-server');
  for (const file of [helper, server]) { copyFileSync(sleepBin, file); chmodSync(file, 0o755); }
  let pids: number[] = [];
  let pane: ReturnType<typeof spawn> | undefined;
  try {
    // The "pane": a process with the helper leading a session and group of its own (as bubblewrap's --new-session
    // makes it) and a server the command started in a session of its own under another name (detached: setsid()).
    const starter = `const { spawn } = require('node:child_process');
for (const file of process.argv.slice(1)) console.log(spawn(file, ['300'], { detached: true, stdio: 'ignore' }).pid);
setInterval(() => {}, 1 << 30);`;
    pane = spawn(process.execPath, ['-e', starter, helper, server], { stdio: ['ignore', 'pipe', 'ignore'] });
    const started = pane;
    let out = '';
    started.stdout!.on('data', chunk => { out += chunk; });
    await until(() => out.trim().split('\n').length >= 2, 'the pane\'s two processes');
    pids = out.trim().split('\n').map(Number);
    // What ps says of them, for a CI log when this fails.
    const table = () => sh('ps -A -o pid= -o ppid= -o pgid= -o args=').split('\n').filter(line => line.includes(dir) || new RegExp(`^\\s*${started.pid}\\s`).test(line)).join('\n');
    await until(() => sh(`ps -o args= -p ${pids[0]}`).trim().startsWith(helper), `the helper running (${pids}):\n${table()}`);
    const groups = parseCodexSandboxGroups(sh(codexSandboxGroupsScript(started.pid!)));
    assert.deepEqual(groups.map(group => group.pid), [pids[0]], `only the sandbox helper that leads its group (pane ${started.pid}):\n${table()}`);
    // Codex gone (its pane killed): the helper lives on, orphaned.
    started.kill('SIGKILL');
    await until(() => started.exitCode !== null || started.signalCode !== null, 'the pane gone');
    assert.ok(alive(pids[0]), 'the orphaned helper still runs');
    assert.deepEqual(sh(codexReapScript(groups)).trim().split('\n'), [String(pids[0])]);
    await until(() => !alive(pids[0]) || sh(`ps -o stat= -p ${pids[0]}`).trim().startsWith('Z'), 'the helper ended');
    assert.ok(alive(pids[1]), 'the server in its own session stays');
    // A PID that now runs something else (another start time) is left alone.
    assert.equal(sh(codexReapScript([{ pid: pids[1], start: 'Thu Jan  1 00:00:00 1970' }])).trim(), '');
    assert.ok(alive(pids[1]));
  } finally {
    // Whatever failed: the pane and its processes go, or the file never ends (its pipe keeps the test process up).
    pane?.kill('SIGKILL');
    for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('codex sandbox reap: the scripts parse and say nothing with nothing to do', () => {
  assert.deepEqual(parseCodexSandboxGroups('12\tSat Dec 12 17:31:23 2026\n1\tx\nnope\n34\t\n'), [{ pid: 12, start: 'Sat Dec 12 17:31:23 2026' }]);
  assert.ok(codexReapScript([{ pid: 12, start: "it's" }]).includes(`[ "$s" = ${q("it's")} ]`));
  if (process.platform !== 'win32') assert.equal(sh(codexReapScript([])).trim(), '');
});
