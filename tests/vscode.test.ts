import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertVsCodeSshPortCompatible,
  buildVsCodeArgs,
  detectVsCode,
  encodeRemotePath,
  vsCodeCandidates,
  vsCodeRemoteUri,
} from '../src/main/vscode';

test('vsCodeCandidates checks platform-appropriate stable VS Code paths', () => {
  const mac = vsCodeCandidates({ platform: 'darwin', env: { PATH: '/usr/bin' }, home: '/Users/alice' });
  assert.equal(mac[0], '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code');
  assert.ok(mac.includes('/Users/alice/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'));
  assert.ok(mac.includes('/opt/homebrew/bin/code'));

  const win = vsCodeCandidates({
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local', ProgramFiles: 'C:\\Program Files', PATH: 'C:\\Tools' },
    home: 'C:\\Users\\Alice',
  });
  assert.equal(win[0], 'C:\\Users\\Alice\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe');
  assert.ok(win.includes('C:\\Program Files\\Microsoft VS Code\\Code.exe'));
  assert.ok(win.includes('C:\\Users\\Alice\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd'));

  const linux = vsCodeCandidates({ platform: 'linux', env: { PATH: '/custom/bin:/usr/bin' }, home: '/home/alice' });
  assert.equal(linux[0], '/custom/bin/code');
  assert.ok(linux.includes('/usr/bin/code'));
  assert.ok(linux.includes('/snap/bin/code'));
});

test('detectVsCode respects LECTERN_VSCODE_CLI override and resolves sibling Code.exe on Windows', async () => {
  const existing = new Set(['/fake/code', 'C:\\App\\Code.exe', 'C:\\App\\bin\\code.cmd']);
  const exists = async (file: string) => existing.has(file);

  assert.equal(await detectVsCode({ env: { LECTERN_VSCODE_CLI: '' }, exists }), undefined);
  assert.equal(await detectVsCode({ env: { LECTERN_VSCODE_CLI: 'none' }, exists }), undefined);
  assert.equal(await detectVsCode({ env: { LECTERN_VSCODE_CLI: '/missing/code' }, exists }), undefined);
  assert.equal(await detectVsCode({ env: { LECTERN_VSCODE_CLI: '/fake/code' }, exists }), '/fake/code');

  const winResolved = await detectVsCode({
    platform: 'win32',
    env: { PATH: 'C:\\App\\bin' },
    home: 'C:\\Users\\Alice',
    exists,
  });
  assert.equal(winResolved, 'C:\\App\\Code.exe');
});

test('encodeRemotePath and vsCodeRemoteUri encode special characters, spaces, and non-ASCII segments safely', () => {
  assert.equal(encodeRemotePath('/home/alice/项目 目录/a #1?.ts'), '/home/alice/%E9%A1%B9%E7%9B%AE%20%E7%9B%AE%E5%BD%95/a%20%231%3F.ts');
  assert.equal(
    vsCodeRemoteUri('devbox', '/home/alice/app'),
    'vscode-remote://ssh-remote+devbox/home/alice/app',
  );
  assert.equal(
    vsCodeRemoteUri('alice@192.0.2.5', '/srv/my repo/README.md'),
    'vscode-remote://ssh-remote+alice%40192.0.2.5/srv/my%20repo/README.md',
  );
  assert.throws(() => encodeRemotePath('relative/path'));
  assert.throws(() => vsCodeRemoteUri('bad host', '/tmp'));
});

test('buildVsCodeArgs generates expected CLI arguments for local and SSH files and folders', () => {
  assert.deepEqual(
    buildVsCodeArgs({ transport: 'local', kind: 'directory', path: '/Users/alice/project' }),
    ['/Users/alice/project'],
  );
  assert.deepEqual(
    buildVsCodeArgs({ transport: 'local', kind: 'file', path: '/Users/alice/project/app.ts' }),
    ['/Users/alice/project/app.ts'],
  );
  assert.deepEqual(
    buildVsCodeArgs({ transport: 'local', kind: 'file', path: '/Users/alice/project/app.ts', line: 42 }),
    ['--goto', '/Users/alice/project/app.ts:42'],
  );
  assert.deepEqual(
    buildVsCodeArgs({ transport: 'ssh', host: 'gpu-box', kind: 'directory', path: '/data/work' }),
    ['--folder-uri', 'vscode-remote://ssh-remote+gpu-box/data/work'],
  );
  assert.deepEqual(
    buildVsCodeArgs({ transport: 'ssh', host: 'gpu-box', kind: 'file', path: '/data/work/train.py' }),
    ['--file-uri', 'vscode-remote://ssh-remote+gpu-box/data/work/train.py'],
  );
});

test('assertVsCodeSshPortCompatible allows matching ports and rejects mismatched custom ports', async () => {
  await assertVsCodeSshPortCompatible('devbox', undefined, async () => 22);
  await assertVsCodeSshPortCompatible('devbox', 2222, async () => 2222);
  await assertVsCodeSshPortCompatible('devbox', 2222, async () => undefined);
  await assert.rejects(
    () => assertVsCodeSshPortCompatible('devbox', 2222, async () => 22),
    /2222/,
  );
});
