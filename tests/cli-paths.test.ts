import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Backend } from '../src/backend';
import { parseHostProbe, hostProbeScript } from '../src/backend/host-probe';
import { runCommand, type Transport } from '../src/backend/transport';
import { missingTools, problemText } from '../src/shared/host-tools';
import type { CliPaths } from '../src/shared/cli-paths';
import { CliPathsStore } from '../src/main/cli-paths-store';
import { probeReply } from './helpers/host-probe';
const posix = process.platform === 'win32' ? 'POSIX shells; Windows runs no local commands' : false;

/** A backend whose machine answers the login shell lookup with `found` and the host check with a complete reply. */
function stubbed(configured: () => CliPaths, found: () => string[] | 'timeout') {
  const backend = new Backend({ shellLookup: true, cliPaths: () => configured() });
  const transport = (backend as any).transport as Transport, scripts = new Map<string, string>();
  transport.run = async (_workspace, script, options = {}) => {
    scripts.set(options.tag!, script);
    if (options.tag === 'host.tools') return { stdout: Buffer.from(probeReply({ extra: ['codex.path=/opt/codex/bin/codex', 'codex.version=codex-cli 0.177.4'] })), stderr: '' };
    if (options.tag !== 'host.shell') throw new Error('reached the target command');
    const marker = /\becho (lectern-shell-[0-9a-f]+)\n/.exec(script)![1], lines = found();
    if (lines === 'timeout') return { stdout: Buffer.from('lectern-shell=/bin/zsh\nlectern-state=timeout\n'), stderr: '' };
    return { stdout: Buffer.from(['lectern-shell=/bin/zsh', 'lectern-state=ran', 'Last login: today', marker, ...lines, `${marker}-end`, ''].join('\n')), stderr: '' };
  };
  return { backend, transport, scripts };
}
const mac = { id: 'm', name: 'm', kind: 'ssh' as const, host: 'mac', cwd: '~' };

test('paths set in Settings win over the login shell\'s finds: their directories lead the PATH and the check verifies them', async () => {
  let configured: CliPaths = { codex: '/opt/codex/bin/codex' };
  let answer: 'ran' | 'timeout' = 'ran';
  const { backend, transport, scripts } = stubbed(() => configured, () => answer === 'timeout' ? 'timeout' : ['path=/Users/u/.nvm/versions/node/v22.17.0/bin:/Users/u/.local/bin:/usr/bin',
    'claude=/Users/u/.local/bin/claude', 'codex=/Users/u/.nvm/versions/node/v22.17.0/bin/codex']);
  try {
    const check = await backend.checkHost(mac);
    assert.ok(check.ok);
    assert.deepEqual(transport.searchPath(mac), ['/opt/codex/bin', '/Users/u/.local/bin']);
    const probe = scripts.get('host.tools')!;
    assert.match(probe, /^lectern_configured codex '\/opt\/codex\/bin\/codex'$/m);
    assert.match(probe, /^lectern_tool claude 'claude' --version 1$/m, 'found by the login shell: must run');
    assert.match(probe, /^lectern_tool codex 'codex' --version 1$/m, 'set in Settings: must run');
    assert.match(probe, /^lectern_tool agy 'agy' --version ''$/m, 'Lectern\'s own PATH: as before');
    assert.deepEqual(check.tools.shell, { path: '/bin/zsh', state: 'ran' });
    assert.equal(check.tools.codex?.shellPath, '/Users/u/.nvm/versions/node/v22.17.0/bin/codex', 'what the field shows once emptied');
    // Emptied in Settings: the login shell's Codex from now on, already before the window checks again.
    configured = {};
    backend.cliPathsChanged(mac);
    assert.deepEqual(transport.searchPath(mac), ['/Users/u/.nvm/versions/node/v22.17.0/bin', '/Users/u/.local/bin']);
    assert.equal(transport.environment(mac).split('\n')[0].startsWith(`export PATH='/Users/u/.nvm/versions/node/v22.17.0/bin':'/Users/u/.local/bin':"$HOME/.local/bin:`), true);
    // A shell that does not answer this time keeps what it found before.
    answer = 'timeout';
    const late = await backend.checkHost(mac, true);
    assert.ok(late.ok && late.tools.shell?.state === 'timeout');
    assert.deepEqual(transport.searchPath(mac), ['/Users/u/.nvm/versions/node/v22.17.0/bin', '/Users/u/.local/bin']);
    // All three set: the login shell is not asked.
    configured = { claude: '/a/claude', agy: '/a/agy', codex: '/a/codex' };
    scripts.clear();
    await backend.checkHost(mac, true);
    assert.equal(scripts.has('host.shell'), false);
    assert.deepEqual(transport.searchPath(mac), ['/a']);
  } finally { await backend.dispose(); }
});

test('LECTERN_LOCAL_PATH (tests) fixes this computer\'s PATH: its login shell is never asked there', async () => {
  const saved = process.env.LECTERN_LOCAL_PATH;
  const { backend, scripts } = stubbed(() => ({}), () => []);
  try {
    process.env.LECTERN_LOCAL_PATH = '/usr/bin:/bin';
    await backend.checkHost({ kind: 'local' });
    assert.deepEqual([...scripts.keys()], ['host.tools']);
  } finally {
    if (saved === undefined) delete process.env.LECTERN_LOCAL_PATH; else process.env.LECTERN_LOCAL_PATH = saved;
    await backend.dispose();
  }
});

test('the check says why a CLI cannot be used: a set path that is no executable file or is not the one run, a failing --version', { skip: posix }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'lectern-cli-check-')));
  const local = { id: 'probe', name: 'probe', kind: 'local' as const, cwd: '/' };
  const probe = async (options: Parameters<typeof hostProbeScript>[0], searchPath: string[] = []) =>
    parseHostProbe((await runCommand(local, hostProbeScript(options), { timeoutMs: 20_000, searchPath })).stdout.toString());
  try {
    for (const dir of ['set', 'other', 'broken']) await mkdir(join(root, dir));
    await writeFile(join(root, 'set/codex'), '#!/bin/sh\necho "codex-cli 0.177.4"\n', { mode: 0o644 });
    await writeFile(join(root, 'other/codex'), '#!/bin/sh\necho "codex-cli 0.1.0"\n', { mode: 0o755 });
    // An npm install whose node is nowhere on the PATH.
    await writeFile(join(root, 'broken/agy'), '#!/bin/sh\necho "warming up" >&2\necho "env: node: No such file or directory" >&2\nexit 127\n', { mode: 0o755 });
    const configured = { codex: join(root, 'set/codex'), claude: join(root, 'nowhere/claude') };
    const tools = await probe({ configured, verify: ['codex', 'claude', 'agy'] }, [join(root, 'set'), join(root, 'other'), join(root, 'broken')]);
    assert.deepEqual(tools.codex?.problem, { reason: 'notExecutable' });
    assert.equal(tools.codex?.configured, join(root, 'set/codex'));
    assert.deepEqual(tools.claude.problem, { reason: 'missing' });
    assert.deepEqual(tools.agy?.problem, { reason: 'failed', detail: 'env: node: No such file or directory' });
    assert.deepEqual(missingTools(tools, ['claude', 'agy', 'codex']).filter(tool => tool !== 'tmux'), ['claude', 'agy', 'codex']);
    assert.equal(problemText(tools.agy!.problem!), '运行 --version 失败：env: node: No such file or directory');
    // Executable now, but another codex comes first on the PATH.
    await chmod(join(root, 'set/codex'), 0o755);
    const shadowed = await probe({ configured: { codex: join(root, 'set/codex') }, verify: ['codex'] }, [join(root, 'other'), join(root, 'set')]);
    assert.deepEqual(shadowed.codex?.problem, { reason: 'shadowed', detail: join(root, 'other/codex') });
    const fine = await probe({ configured: { codex: join(root, 'set/codex') }, verify: ['codex'] }, [join(root, 'set')]);
    assert.deepEqual(fine.codex, { path: join(root, 'set/codex'), version: 'codex-cli 0.177.4', configured: join(root, 'set/codex') });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('with a login shell whose profile adds an npm install: the check finds it, verifies it, and commands run it with its node', { skip: posix }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'lectern-cli-lookup-')));
  const bin = join(root, '.nvm/versions/node/v22.17.0/bin');
  const saved = { HOME: process.env.HOME, SHELL: process.env.SHELL, LECTERN_LOCAL_PATH: process.env.LECTERN_LOCAL_PATH };
  const backend = new Backend({ shellLookup: true, cliPaths: () => ({}) });
  try {
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, 'codex'), '#!/usr/bin/env node\nthis is JavaScript: only the node beside it can run it\n', { mode: 0o755 });
    await writeFile(join(bin, 'node'), '#!/bin/sh\necho "codex-cli 0.177.4 (run by $1)"\n', { mode: 0o755 });
    // Only the profile knows where it is (as nvm.sh in ~/.bashrc would).
    await writeFile(join(root, '.bash_profile'), 'echo "Welcome back"\nexport PATH="$HOME/.nvm/versions/node/v22.17.0/bin:$PATH"\n');
    Object.assign(process.env, { HOME: root, SHELL: '/bin/bash' });
    delete process.env.LECTERN_LOCAL_PATH;
    const check = await backend.checkHost({ kind: 'local' });
    assert.ok(check.ok, check.ok ? '' : check.message);
    assert.deepEqual(check.tools.shell, { path: '/bin/bash', state: 'ran' });
    assert.deepEqual(check.tools.codex, { path: join(bin, 'codex'), version: `codex-cli 0.177.4 (run by ${join(bin, 'codex')})`, shellPath: join(bin, 'codex') });
    const local = { id: 'l', name: 'l', kind: 'local' as const, cwd: root };
    const { stdout } = await (backend as any).transport.run(local, 'codex --version');
    assert.equal(stdout.toString().trim(), `codex-cli 0.177.4 (run by ${join(bin, 'codex')})`);
  } finally {
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    await backend.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

test('Settings → CLI locations are kept per machine, written whole, and refused when invalid', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lectern-cli-paths-store-'));
  try {
    const store = new CliPathsStore(root);
    await store.load();
    assert.deepEqual(await store.set({ kind: 'local' }, { codex: '/Users/u/.nvm/versions/node/v22.17.0/bin/codex', claude: '' }), { codex: '/Users/u/.nvm/versions/node/v22.17.0/bin/codex' });
    await store.set({ kind: 'ssh', host: 'gpu', port: 2222 }, { agy: '/opt/agy/agy' });
    await assert.rejects(store.set({ kind: 'ssh', host: 'gpu' }, { agy: 'agy' }));
    await assert.rejects(store.set({ kind: 'ssh', host: '-oProxyCommand=x' }, {}));
    const again = new CliPathsStore(root);
    await again.load();
    assert.deepEqual(again.get({ kind: 'local' }), { codex: '/Users/u/.nvm/versions/node/v22.17.0/bin/codex' });
    assert.deepEqual(again.get({ kind: 'ssh', host: 'gpu', port: 2222 }), { agy: '/opt/agy/agy' });
    assert.deepEqual(again.get({ kind: 'ssh', host: 'gpu' }), {}, 'another port is another machine');
    await again.set({ kind: 'local' }, {});
    assert.deepEqual(JSON.parse(await readFile(join(root, 'cli-paths.json'), 'utf8')), { machines: [{ kind: 'ssh', host: 'gpu', port: 2222, paths: { agy: '/opt/agy/agy' } }] });
    await writeFile(join(root, 'cli-paths.json'), '{ not json');
    await again.load();
    assert.deepEqual(again.list(), [], 'an unreadable file is no paths, never a failed start');
  } finally { await rm(root, { recursive: true, force: true }); }
});
