import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transport, boundedProbe, quoteShell, shellEnvironment } from '../src/backend/transport';
import type { Workspace } from '../src/shared/types';
const exec = promisify(execFile);

test('non-interactive PATH uses a unique nvm installation and refuses ambiguity without sourcing profiles', { skip: process.platform === 'win32' ? 'POSIX shell fixture; Windows runs no local commands' : false }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'lectern-nvm-')), nvm = join(root, 'nvm with spaces');
  const first = join(nvm, 'versions/node/v1.2.3/bin'), second = join(nvm, 'versions/node/v2.3.4/bin');
  try {
    await mkdir(first, { recursive: true });
    await writeFile(join(first, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    // Model command discovery explicitly, so a machine-wide Claude installed on
    // the test host cannot change which fallback branch this fixture exercises.
    const inspect = async (existing: boolean) => {
      const { stdout } = await exec('/bin/sh', ['-c', `command() { return ${existing ? '0' : '1'}; }\n${shellEnvironment()}printf '%s\\0%s' "$PATH" "$lectern_claude_path_error"`], { env: { HOME: root, NVM_DIR: nvm, PATH: '/usr/bin:/bin' } });
      return stdout.split('\0');
    };
    const [uniquePath, noError] = await inspect(false);
    assert.equal(uniquePath.split(':')[0], first); assert.equal(noError, '');
    await mkdir(second, { recursive: true });
    await writeFile(join(second, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    const [ambiguousPath, error] = await inspect(false);
    assert.equal(ambiguousPath.includes(nvm), false); assert.match(error, /Multiple nvm Claude installations/);
    const [existingPath, existingError] = await inspect(true);
    assert.equal(existingPath.includes(nvm), false); assert.equal(existingError, '');
    assert.equal(shellEnvironment().includes('.zshrc'), false);
    assert.equal(shellEnvironment().includes('source '), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('codex in nvm joins the PATH though claude is elsewhere; several versions go by nvm\'s default version', { skip: process.platform === 'win32' ? 'POSIX shell fixture; Windows runs no local commands' : false }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'lectern-nvm-codex-')), nvm = join(root, 'nvm');
  const bin = (version: string) => join(nvm, 'versions/node', version, 'bin');
  const install = async (version: string, name: string) => {
    await mkdir(bin(version), { recursive: true });
    await writeFile(join(bin(version), name), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  };
  // claude on the PATH (a native install in ~/.local/bin), nothing else: as a Mac with Claude Code and an nvm Codex.
  const inspect = async (claudeOnPath = true) => {
    // Ignore any system-wide codex added by shellEnvironment. Only bins created by this test count.
    const command = `command() {
      case "$2" in (claude) return ${claudeOnPath ? 0 : 1} ;; esac
      case "$PATH" in ("$NVM_DIR"/*) [ -x "\${PATH%%:*}/$2" ] ;; (*) return 1 ;; esac
    }`;
    const { stdout } = await exec('/bin/sh', ['-c', `${command}\n${shellEnvironment()}printf '%s\\0%s' "$PATH" "$lectern_claude_path_error"`],
      { env: { HOME: root, NVM_DIR: nvm, PATH: '/usr/bin:/bin' } });
    const [path, error] = stdout.split('\0');
    return { first: path.split(':')[0], path, error };
  };
  try {
    await install('v22.17.0', 'codex');
    assert.equal((await inspect()).first, bin('v22.17.0'), 'the one nvm version with codex');
    await install('v20.11.1', 'codex');
    assert.equal((await inspect()).path.includes(nvm), false, 'two and no default: none picked');
    await mkdir(join(nvm, 'alias'), { recursive: true });
    for (const [alias, picked] of [['22', 'v22.17.0'], ['v20.11.1', 'v20.11.1'], ['20.11', 'v20.11.1'], ['lts/*', undefined], ['node', undefined], ['2', undefined]] as const) {
      await writeFile(join(nvm, 'alias/default'), `${alias}\n`);
      const { first, path } = await inspect();
      assert.equal(picked ? first : path.includes(nvm), picked ? bin(picked) : false, `default ${alias}`);
    }
    // Claude Code in two versions too: the default decides, and no ambiguity is reported then.
    await install('v22.17.0', 'claude'); await install('v20.11.1', 'claude');
    await writeFile(join(nvm, 'alias/default'), 'v20.11.1\n');
    const both = await inspect(false);
    assert.equal(both.first, bin('v20.11.1')); assert.equal(both.error, '');
    await writeFile(join(nvm, 'alias/default'), 'lts/*\n');
    assert.match((await inspect(false)).error, /Multiple nvm Claude installations/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a rehearsal (demo mode) slows every command and fails the named one before it runs', { skip: process.platform === 'win32' ? 'POSIX shell fixture; Windows runs no local commands' : false }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lectern-rehearsal-'));
  const transport = new Transport(undefined, { rehearsal: tag => ({ delayMs: 60, error: tag === 'refused' ? 'Rehearsed failure: refused' : undefined }) });
  const local: Workspace = { id: 'local', name: 'Local', kind: 'local', cwd: dir };
  try {
    const started = Date.now();
    assert.equal((await transport.run(local, 'printf ok')).stdout.toString(), 'ok');
    assert.ok(Date.now() - started >= 55, 'the command waited first');
    await assert.rejects(transport.run(local, `touch ${join(dir, 'ran')}`, { tag: 'refused' }), /Rehearsed failure: refused/);
    await assert.rejects(stat(join(dir, 'ran')), 'a refused command never runs');
  } finally {
    await transport.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});

test('closing the transport cancels a pending local read-only probe including its child', {
  skip: process.platform === 'win32' && 'local probes are POSIX only', timeout: 8000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lectern-idle-probe-'));
  const transport = new Transport(), ready = join(dir, 'ready'), leaked = join(dir, 'leaked');
  const workspace: Workspace = { id: 'test', name: 'test', kind: 'local', cwd: dir };
  try {
    const inner = `touch ${quoteShell(ready)}; sleep 1; touch ${quoteShell(leaked)}`;
    const probe = transport.run(workspace, boundedProbe(`sh -c ${quoteShell(inner)}`), { cancelOnDispose: true });
    const outcome = assert.rejects(probe);
    for (let n = 0; n < 100 && !await stat(ready).catch(() => undefined); n++)
      await new Promise(resolve => setTimeout(resolve, 25));
    await stat(ready);
    await transport.dispose();
    await outcome;
    await new Promise(resolve => setTimeout(resolve, 1100));
    await assert.rejects(stat(leaked), { code: 'ENOENT' });
  } finally {
    await transport.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
