// When the pane's agy started: the poll's AGY_PROCESS_AGE (the target's clock and `ps -o etime=`) and its parser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { AGY_PROCESS_AGE, agyProcessStart } from '../src/agy/discovery';

test('agyProcessStart reads ps etime in all its forms', () => {
  assert.equal(agyProcessStart('1000 00:07'), (1000 - 7) * 1000);
  assert.equal(agyProcessStart('100000 01:02:03\n'), (100000 - 3723) * 1000);
  assert.equal(agyProcessStart('1000000 2-01:02:03'), (1000000 - 2 * 86400 - 3723) * 1000);
  // No pane, no process, or something else: nothing known.
  for (const text of ['', '1000 ', '1000 abc', 'x 00:07']) assert.equal(agyProcessStart(text), undefined);
});

test('the poll script finds the pane\'s process and how long it has run', { skip: process.platform === 'win32' && 'POSIX sh' }, () => {
  const sep = '|~lectern~|';
  const panes = [`%3${sep}1${sep}/x`, `%7${sep}${process.pid}${sep}/x`].join('\n');
  const run = (pane: string) => execFileSync('sh', ['-c', `p=${pane}; lectern_panes=$1\n${AGY_PROCESS_AGE}`, 'sh', panes]).toString();
  const started = agyProcessStart(run('%7'));
  const expected = Date.now() - process.uptime() * 1000;
  assert.ok(started !== undefined && Math.abs(started - expected) < 2500, `${started} vs ${expected}`);
  // No pane: nothing printed.
  assert.equal(execFileSync('sh', ['-c', `p=; lectern_panes=$1\n${AGY_PROCESS_AGE}`, 'sh', panes]).toString(), '');
});

test('the poll script reads AGY_CLI_AUTO_COMPACT_OVERRIDE from the environment agy started with', { skip: process.platform === 'win32' && 'POSIX sh' }, async () => {
  const { spawn } = await import('node:child_process');
  const { AGY_COMPACT_OVERRIDE } = await import('../src/agy/discovery');
  // Stand-ins for agy: one started with the variable (among others), one without.
  const start = (env: NodeJS.ProcessEnv) => spawn('sleep', ['30'], { env: { PATH: process.env.PATH, ...env }, stdio: 'ignore' });
  const withIt = start({ A_BEFORE: 'x y', AGY_CLI_AUTO_COMPACT_OVERRIDE: '80%', Z_AFTER: '1' }), without = start({ OTHER: '1' });
  try {
    await new Promise(resolve => setTimeout(resolve, 300));
    const read = (pid: string) => execFileSync('sh', ['-c', `pp=${pid}\n${AGY_COMPACT_OVERRIDE}`]).toString();
    assert.equal(read(String(withIt.pid)).trim(), '80%');
    assert.equal(read(String(without.pid)).trim(), '');
    // No process known (no pane): nothing.
    assert.equal(execFileSync('sh', ['-c', `pp=\n${AGY_COMPACT_OVERRIDE}`]).toString(), '');
    assert.equal(execFileSync('sh', ['-c', `pp='1;x'\n${AGY_COMPACT_OVERRIDE}`]).toString(), '');
  } finally { withIt.kill(); without.kill(); }
});
