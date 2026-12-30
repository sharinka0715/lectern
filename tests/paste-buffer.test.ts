import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { checkedBufferLoad } from '../src/backend/paste-buffer';
import { quoteShell as q } from '../src/backend/transport';
import { isolateTmux } from './helpers/private-tmux';

const posix = { skip: process.platform === 'win32' };
const sample = "中文 🐾\n\n'$(exit 5) \\ $HOME ;\r\n\n";
const load = checkedBufferLoad((...args) => ['fixture', ...args].map(q).join(' '), 'my-buffer', Buffer.byteLength(sample));

test('only an unverified staging operation may repeat, never paste or Enter', posix, t => {
  const root = mkdtempSync('/tmp/lt-buffer-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const run = (fault: string, input = sample) => spawnSync('sh', ['-c', `
    cd ${q(root)}
    : > actions
    fixture() {
      echo "$1" >> actions
      if [ "$1" = delete-buffer ]; then return 0; fi
      case "$FAULT" in
        missing) cat >/dev/null; return 0 ;;
        changed) cat >/dev/null; printf '%s' 'different'; return 0 ;;
        once) if [ ! -f first ]; then touch first; cat >/dev/null; return 1; fi ;;
      esac
      cat
    }
    ${load} || exit 1
    echo paste
    if [ "$FAULT" = lost ]; then exit 2; fi
    echo enter
  `], { input, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', FAULT: fault } });
  const actions = () => readFileSync(root + '/actions', 'utf8').trim().split('\n').filter(Boolean);
  const ok = run('once');
  assert.equal(ok.status, 0);
  assert.deepEqual(actions(), ['load-buffer', 'load-buffer']);
  assert.equal(ok.stdout, 'paste\nenter\n');
  for (const fault of ['changed', 'missing']) {
    const fail = run(fault);
    assert.equal(fail.status, 1);
    assert.equal(fail.stdout, '');
    assert.deepEqual(actions(), ['load-buffer', 'load-buffer', 'delete-buffer']);
  }
  const short = run('none', sample.trim());
  assert.equal(short.status, 1);
  assert.equal(short.stdout, '');
  assert.deepEqual(actions(), []);
  const lost = run('lost');
  assert.equal(lost.status, 2);
  assert.equal(lost.stdout, 'paste\n');
  assert.equal(lost.stderr, '');
  assert.deepEqual(actions(), ['load-buffer']);
});

test('real tmux staging preserves large UTF-8, shell literals, CRLF and trailing blank lines on stdin', posix, t => {
  const server = isolateTmux('staging');
  t.after(() => server.cleanup());
  try { server.tmux('-V'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || process.env.CI) throw error;
    t.skip('tmux unavailable'); return;
  }
  server.tmux('-f', '/dev/null', 'new-session', '-d', '-s', 'test', 'cat');
  const tmux = (...args: string[]) => ['tmux', ...server.args(...args)].map(q).join(' ');
  for (const input of [sample, sample.repeat(6000)]) {
    const script = checkedBufferLoad(tmux, 'literal', Buffer.byteLength(input));
    assert.equal(script.includes(sample), false);
    const run = spawnSync('sh', ['-c', script], { input, encoding: 'utf8', timeout: 10000 });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, '');
    assert.equal(server.tmux('save-buffer', '-b', 'literal', '-'), input);
  }
});
