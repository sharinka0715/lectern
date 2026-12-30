import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loginShellScript, parseLoginShell, searchDirectories, type LoginShellLookup } from '../src/backend/login-shell';
import { shellEnvironment } from '../src/backend/transport';
import { cliPathProblem, validCliPaths } from '../src/shared/cli-paths';
const exec = promisify(execFile);
const posix = process.platform === 'win32' ? 'POSIX shells; Windows runs no local commands' : false;
const marker = 'lectern-shell-0123456789abcdef01234567';

test('the report counts only absolute paths named as the CLI, between the markers, whatever the shell printed', () => {
  const reply = ['lectern-shell=/bin/zsh', 'lectern-state=ran', 'Welcome to Ubuntu', `noise without newline${marker}`, marker,
    'path=/home/u/.nvm/versions/node/v22.17.0/bin:/opt/homebrew/bin:/usr/bin', 'oh-my-zsh: update? [Y/n]',
    'claude=claude: aliased to /opt/claude/bin/claude', 'agy=/opt/homebrew/bin/agy-beta', 'codex=/home/u/.nvm/versions/node/v22.17.0/bin/codex',
    `${marker}-end`, 'claude=/after/the/end/claude', ''].join('\n');
  assert.deepEqual(parseLoginShell(reply, marker), { shell: '/bin/zsh', state: 'ran', paths: { codex: '/home/u/.nvm/versions/node/v22.17.0/bin/codex' }, ranks: { codex: 0 } });
  // Cut off before the end marker: nothing is taken from it.
  assert.equal(parseLoginShell(reply.split(`${marker}-end`)[0], marker).state, 'failed');
  for (const state of ['timeout', 'unsupported', 'none'] as const)
    assert.deepEqual(parseLoginShell(`lectern-shell=/bin/tcsh\nlectern-state=${state}\n`, marker), { shell: '/bin/tcsh', state, paths: {}, ranks: {} });
  assert.deepEqual(parseLoginShell('', marker), { state: 'failed', paths: {}, ranks: {} });
  // fnm's directory for one shell: the installation it links to is kept instead.
  const fnm = ['lectern-state=ran', marker, 'path=/run/user/1/fnm_multishells/42_17/bin:/usr/bin', 'codex=/run/user/1/fnm_multishells/42_17/bin/codex',
    'codex.real=/home/u/.local/share/fnm/node-versions/v22.17.0/installation/bin/codex', `${marker}-end`].join('\n');
  assert.equal(parseLoginShell(fnm, marker).paths.codex, '/home/u/.local/share/fnm/node-versions/v22.17.0/installation/bin/codex');
});

test('the PATH Lectern builds: set paths first, then the login shell\'s finds in its order, never a system directory', () => {
  const found: LoginShellLookup = { state: 'ran', ranks: { claude: 3, agy: 0, codex: 1 },
    paths: { claude: '/home/u/.local/bin/claude', agy: '/usr/bin/agy', codex: '/home/u/.nvm/versions/node/v22.17.0/bin/codex' } };
  assert.deepEqual(searchDirectories({}, found), ['/home/u/.nvm/versions/node/v22.17.0/bin', '/home/u/.local/bin']);
  assert.deepEqual(searchDirectories({ codex: '/opt/codex/bin/codex' }, found), ['/opt/codex/bin', '/home/u/.local/bin']);
  assert.deepEqual(searchDirectories({ claude: '/opt/tools/claude', codex: '/opt/tools/codex' }), ['/opt/tools']);
  assert.deepEqual(searchDirectories({ agy: '/usr/bin/agy' }, found), ['/usr/bin', '/home/u/.nvm/versions/node/v22.17.0/bin', '/home/u/.local/bin']);
  assert.deepEqual(searchDirectories({}), []);
});

test('a path set in Settings must be absolute, plain, named as the CLI, in a folder a PATH can hold', () => {
  assert.equal(cliPathProblem('codex', '/Users/me/.nvm/versions/node/v22.17.0/bin/codex'), undefined);
  assert.equal(cliPathProblem('codex', 'bin/codex'), 'cliPaths.notAbsolute');
  assert.equal(cliPathProblem('codex', '/opt/co\ndex/codex'), 'cliPaths.controlCharacters');
  assert.equal(cliPathProblem('codex', '/opt/bin/codex-cli'), 'cliPaths.wrongName');
  assert.equal(cliPathProblem('claude', '/opt/bin/codex'), 'cliPaths.wrongName');
  assert.equal(cliPathProblem('agy', '/opt/a:b/agy'), 'cliPaths.colon');
  assert.deepEqual(validCliPaths({ claude: '/a/claude', agy: '', codex: undefined }), { claude: '/a/claude' });
  assert.throws(() => validCliPaths({ gemini: '/a/gemini' }));
  assert.throws(() => validCliPaths({ codex: 'codex' }));
});

/** A HOME of the test's own holding `files` (rc files, a CLI): the login shell runs with it, never this machine's user's. */
async function home(files: Record<string, string>) {
  const { realpath } = await import('node:fs/promises');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'lectern-login-')));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(join(root, name, '..'), { recursive: true });
    await writeFile(join(root, name), content, { mode: name.includes('/bin/') ? 0o755 : 0o644 });
  }
  return root;
}
/** The lookup as Lectern runs it, with only the test's HOME, SHELL and a bare PATH. */
async function lookUp(shell: string, root: string, timeoutSeconds = 10) {
  const env = { HOME: root, SHELL: shell, PATH: '/usr/bin:/bin', TMPDIR: root, XDG_CONFIG_HOME: join(root, '.config'), XDG_DATA_HOME: join(root, '.local/share'), LANG: 'C.UTF-8' };
  const { stdout } = await exec('/bin/sh', ['-c', loginShellScript(marker, timeoutSeconds)], { env, timeout: 30_000 });
  return parseLoginShell(stdout, marker);
}
const which = (name: string) => ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin'].map(dir => join(dir, name)).find(existsSync);
const cli = (output: string) => `#!/bin/sh\necho ${JSON.stringify(output)}\n`;

// Each shell's profile puts ~/tools/bin on the PATH (with a greeting, an alias and a function to ignore): only a run
// that reads the profile finds the test's codex. System directories can contain any CLI.
// Plant a real executable behind the alias and function so reporting either as a path fails.
const shells: { name: string; files: Record<string, string> }[] = [
  { name: 'bash', files: { '.bash_profile': '. "$HOME/.bashrc"\n', '.bashrc': 'echo "Welcome, bash user"\nexport PATH="$HOME/tools/bin"\nalias agy=/nowhere/agy\nclaude() { echo not a path; }\n' } },
  { name: 'zsh', files: { '.zshrc': 'print -P "%F{green}zsh ready%f"\nexport PATH="$HOME/tools/bin"\nalias agy=/nowhere/agy\nclaude() { echo not a path }\n' } },
  { name: 'dash', files: { '.profile': 'echo "dash here"\nexport PATH="$HOME/tools/bin"\nalias agy=/nowhere/agy\nclaude() { echo not a path; }\n' } },
  { name: 'fish', files: { '.config/fish/config.fish': 'echo "Hello from fish"\nset -gx PATH $HOME/tools/bin\nalias agy=/nowhere/agy\nfunction claude; echo not a path; end\n' } },
];
for (const { name, files } of shells) {
  const shell = which(name);
  test(`${name}: the profile's PATH finds codex; aliases and functions do not count`, { skip: posix || (!shell && `${name} is not installed`) }, async () => {
    const root = await home({ ...files, 'tools/bin/codex': cli('codex-cli 0.177.4'),
      'tools/bin/agy': cli('actual agy'), 'tools/bin/claude': cli('actual claude') });
    const bare = await home({ 'tools/bin/codex': cli('codex-cli 0.177.4') });
    try {
      const found = await lookUp(shell!, root);
      assert.deepEqual(found, { shell, state: 'ran', paths: {
        codex: join(root, 'tools/bin/codex'), claude: join(root, 'tools/bin/claude'), agy: join(root, 'tools/bin/agy'),
      }, ranks: { codex: 0, claude: 0, agy: 0 } });
      assert.deepEqual(searchDirectories({}, found), [join(root, 'tools/bin')]);
      const baseline = await lookUp(shell!, bare);
      assert.equal(baseline.state, 'ran');
      assert.notEqual(baseline.paths.codex, join(bare, 'tools/bin/codex'), 'without the profile');
    } finally { await rm(root, { recursive: true, force: true }); await rm(bare, { recursive: true, force: true }); }
  });
}

/** Whether a process is gone (or only a zombie waiting for its parent). */
async function gone(pid: number) {
  try { process.kill(pid, 0); } catch { return true; }
  const { stdout } = await exec('ps', ['-o', 'stat=', '-p', String(pid)]).catch(() => ({ stdout: '' }));
  return !stdout.trim() || stdout.trim().startsWith('Z');
}

test('a profile that hangs or replaces the shell is stopped with what it started, and finds nothing', { skip: posix }, async () => {
  // As `exec tmux` in ~/.zshrc would: the shell becomes something that never reports.
  const root = await home({ '.bash_profile': 'sleep 33 & echo $! > "$HOME/child"\necho $$ > "$HOME/shell"\nexec sleep 34\n' });
  try {
    const started = Date.now();
    assert.deepEqual(await lookUp('/bin/bash', root, 1), { shell: '/bin/bash', state: 'timeout', paths: {}, ranks: {} });
    assert.ok(Date.now() - started < 8000, 'stopped at its time limit');
    for (const file of ['child', 'shell']) {
      const pid = Number(await readFile(join(root, file), 'utf8'));
      assert.ok(pid > 1 && await gone(pid), `${file} ${pid} was stopped`);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('no login shell, or one that is not run (csh): nothing is looked up', { skip: posix }, async () => {
  const root = await home({});
  try {
    assert.equal((await lookUp('/bin/tcsh-not-here', root)).state, 'none');
    await writeFile(join(root, 'tcsh'), '#!/bin/sh\necho should not run > "$HOME/ran"\n', { mode: 0o755 });
    assert.deepEqual(await lookUp(join(root, 'tcsh'), root), { shell: join(root, 'tcsh'), state: 'unsupported', paths: {}, ranks: {} });
    assert.equal(existsSync(join(root, 'ran')), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('fnm: a path in its per-shell directory is taken as the installation it links to', { skip: posix }, async () => {
  const install = '.local/share/fnm/node-versions/v22.17.0/installation';
  const root = await home({ [`${install}/bin/codex`]: cli('codex-cli 0.177.4'),
    '.bash_profile': 'export PATH="$HOME/.local/state/fnm_multishells/4242_1700000000000/bin"\n' });
  try {
    await mkdir(join(root, '.local/state/fnm_multishells'), { recursive: true });
    await symlink(join(root, install), join(root, '.local/state/fnm_multishells/4242_1700000000000'));
    const found = await lookUp('/bin/bash', root);
    assert.equal(found.paths.codex, join(root, install, 'bin/codex'));
    assert.deepEqual(searchDirectories({}, found), [join(root, install, 'bin')]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('an npm install runs from the PATH Lectern builds: the CLI\'s `#!/usr/bin/env node` finds the node beside it', { skip: posix }, async () => {
  const root = await home({ 'nvm/bin/codex': '#!/usr/bin/env node\nconsole.log("never read by sh")\n', 'nvm/bin/node': '#!/bin/sh\necho "codex-cli 0.177.4 (node beside it: $1 $2)"\n' });
  const run = (directories: string[]) => exec('/bin/sh', ['-c', `${shellEnvironment('ssh', directories)}codex --version`], { env: { HOME: join(root, 'home'), PATH: '/usr/bin:/bin' } });
  try {
    const { stdout } = await run([join(root, 'nvm/bin')]);
    assert.equal(stdout.trim(), `codex-cli 0.177.4 (node beside it: ${join(root, 'nvm/bin/codex')} --version)`);
    // Without its directory this codex is out of reach (another one on this machine may answer instead).
    assert.doesNotMatch(await run([]).then(({ stdout }) => stdout, () => ''), /node beside it/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
