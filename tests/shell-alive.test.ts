import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { SHELL_ALIVE } from '../src/shared/shell-alive';

const posix = { skip: process.platform === 'win32' };
const alive = (pid: number | string) =>
  execFileSync('/bin/sh', ['-c', `${SHELL_ALIVE}\nif lectern_alive "$1"; then echo alive; else echo gone; fi`, 'sh', String(pid)], { encoding: 'utf8' }).trim();
const killZero = (pid: number) =>
  execFileSync('/bin/sh', ['-c', 'if kill -0 "$1" 2>/dev/null; then echo alive; else echo gone; fi', 'sh', String(pid)], { encoding: 'utf8' }).trim();

test('lectern_alive: a running process is alive, an exited one and a zombie are gone', posix, async t => {
  // The shell starts a short sleep in the background and then becomes a long one (exec): the short sleep's parent never
  // waits for it, so once it ends it stays a zombie, as an exited Codex did under a tmux server that did not reap it.
  const parent = spawn('/bin/sh', ['-c', 'sleep 0.1 & echo $!; exec sleep 5'], { stdio: ['ignore', 'pipe', 'ignore'] });
  t.after(() => { parent.kill('SIGKILL'); });
  const [chunk] = await once(parent.stdout!, 'data') as [Buffer];
  const child = Number(chunk.toString().trim());
  assert.ok(child > 0);
  assert.equal(alive(parent.pid!), 'alive', 'the running parent');
  for (const end = Date.now() + 3000; !/Z/.test(execFileSync('ps', ['-p', String(child), '-o', 'stat='], { encoding: 'utf8' }).trim());) {
    assert.ok(Date.now() < end, 'the child became a zombie');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal(killZero(child), 'alive', 'kill -0 alone takes the zombie for a running process');
  assert.equal(alive(child), 'gone', 'lectern_alive does not');
  assert.equal(alive(999999999), 'gone', 'no such process');
  assert.equal(alive(''), 'gone', 'no pid at all');
});
