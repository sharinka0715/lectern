// Run after npm run build. Verifies the "Open in VS Code" button and context-menu entries:
// 1. Hidden everywhere when VS Code is not installed (LECTERN_VSCODE_CLI=none).
// 2. Local folder, local file (with and without cited line -> --goto), and tree context menu.
// 3. SSH remote folder & file (including spaces and CJK path segments -> vscode-remote://ssh-remote+host/...).
// 4. SSH custom port mismatch against ~/.ssh/config surfaces an actionable error without spawning VS Code.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { openKept } from './fixtures/tabs.mjs';

const output = path.resolve('test-results', 'vscode-open');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-vscode-open-')));
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile');
const home = path.join(root, 'home');
const claudeDir = path.join(root, 'claude-local');
const remoteHome = path.join(root, 'remote-home');
const remoteClaudeDir = path.join(remoteHome, '.claude');
const fakeBin = path.join(root, 'fake-bin');
const fakeHostBin = path.join(root, 'fake-host-bin');
const callsFile = path.join(root, 'vscode-calls.jsonl');

const localFolder = path.join(root, 'local-notes');
const remoteFolder = path.join(root, 'remote-space', '中文 project');
const remotePortFolder = path.join(root, 'remote-port-project');

for (const dir of [
  profile, home, claudeDir, remoteClaudeDir, fakeBin, fakeHostBin,
  path.join(localFolder, 'src'),
  path.join(remoteFolder, 'src'),
  remotePortFolder,
]) {
  await mkdir(dir, { recursive: true });
}

await Promise.all([
  writeFile(path.join(localFolder, 'src', 'app.ts'), 'export const app = 1;\nexport const two = 2;\nexport const three = 3;\n'),
  writeFile(path.join(localFolder, 'README.md'), '# 说明\n'),
  writeFile(path.join(remoteFolder, 'src', 'remote.ts'), 'export const remote = true;\n'),
  writeFile(path.join(remoteFolder, 'notes.md'), '# 远程说明\n'),
  writeFile(path.join(remotePortFolder, 'index.ts'), 'export const portTest = 2222;\n'),
]);

async function createSavedConversation(configDir, folder, name, replyText, minute) {
  const project = path.join(configDir, 'projects', folder.replace(/[/.]/g, '-'));
  await mkdir(project, { recursive: true });
  const sessionId = randomUUID(), user = randomUUID(), assistant = randomUUID();
  const at = n => new Date(Date.UTC(2026, 0, 1, 0, minute, n)).toISOString();
  await writeFile(path.join(project, `${sessionId}.jsonl`), [
    { type: 'user', uuid: user, parentUuid: null, sessionId, cwd: folder, timestamp: at(0), message: { role: 'user', content: `${name} 的问题` } },
    { type: 'assistant', uuid: assistant, parentUuid: user, sessionId, cwd: folder, timestamp: at(1),
      message: { role: 'assistant', id: assistant, content: [{ type: 'text', text: replyText }], stop_reason: 'end_turn' } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  return { sessionId, name };
}

const localSession = await createSavedConversation(claudeDir, localFolder, '本机会话', '看看 src/app.ts:2 的实现。', 1);
const sshSession = await createSavedConversation(remoteClaudeDir, remoteFolder, '远程会话', '远程文件在 src/remote.ts 。', 2);
const sshPortSession = await createSavedConversation(remoteClaudeDir, remotePortFolder, '自定义端口会话', '入口文件是 index.ts 。', 3);

await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([
  { id: 'local-ws', name: '本地笔记', kind: 'local', cwd: localFolder },
  { id: 'ssh-ws', name: '远程项目', kind: 'ssh', host: 'devbox', cwd: remoteFolder },
  { id: 'ssh-port-ws', name: '端口不匹配项目', kind: 'ssh', host: 'devbox', port: 2222, cwd: remotePortFolder },
]));

// Scripted fake `tmux` for the simulated remote host (so macOS runners without system tmux still work).
await writeFile(path.join(fakeHostBin, 'tmux'), `#!/bin/sh
case " $* " in *" -V "*) printf 'tmux 3.4\\n'; exit 0;; esac
printf 'no server running on /tmp/tmux-%s/default\\n' "$(id -u)" >&2; exit 1
`, { mode: 0o700 });

// Scripted fake `ssh` that resolves `devbox` to port 22 via `-G` and executes remote commands locally against remoteHome.
await writeFile(path.join(fakeBin, 'ssh'), `#!/bin/sh
case " $* " in
  *" -V "*) printf 'OpenSSH_9.8p1, LibreSSL 3.3.6\\n' >&2; exit 0;;
  *" -G "*) printf 'hostname devbox\\nport 22\\ncontrolpath none\\n'; exit 0;;
  *" -O check "*|*" -O stop "*|*" -O exit "*|*" -f -N "*) exit 0;;
  *)
    export HOME=${JSON.stringify(remoteHome)}
    unset CLAUDE_CONFIG_DIR
    export PATH=${JSON.stringify(fakeHostBin)}:"$PATH"
    exec sh -s;;
esac
`, { mode: 0o700 });

// Recorder script + executable fake `code` CLI that logs argv & verifies Electron env vars were stripped.
const recorder = path.join(root, 'record-vscode.mjs');
await writeFile(recorder, `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify({
  argv: process.argv.slice(2),
  electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null,
}) + '\\n');
`);
const fakeCode = path.join(fakeBin, 'code');
await writeFile(fakeCode, `#!/bin/sh
exec ${JSON.stringify(process.execPath)} ${JSON.stringify(recorder)} "$@"
`, { mode: 0o700 });

const encodeRemote = absPath => absPath.split('/').map(segment => encodeURIComponent(segment)).join('/');

async function readCalls() {
  const raw = await readFile(callsFile, 'utf8').catch(() => '');
  return raw.split('\n').filter(Boolean).map(line => JSON.parse(line));
}

async function waitForCallCount(expectedCount) {
  let calls = [];
  for (const until = Date.now() + 8000; Date.now() < until; await new Promise(r => setTimeout(r, 50))) {
    calls = await readCalls();
    if (calls.length >= expectedCount) return calls;
  }
  throw new Error(`Expected ${expectedCount} VS Code invocation(s), saw ${calls.length}: ${JSON.stringify(calls)}`);
}

const baseEnv = {
  ...privateServer.env,
  HOME: home,
  LECTERN_LOCALE: 'zh-CN',
  CLAUDE_CONFIG_DIR: claudeDir,
  LECTERN_USER_DATA: profile,
  LECTERN_LOG_DIR: path.join(output, 'diagnostics'),
  LECTERN_DIAGNOSTIC_CONTENT: '0',
  LECTERN_TEST_SSH_CONTROL_ROOT: root,
  PATH: `${fakeBin}:${process.env.PATH}`,
};
delete baseEnv.ELECTRON_RUN_AS_NODE;
delete baseEnv.LECTERN_DEV_URL;

let app;
const errors = [];

const launch = async vscodeCli => {
  app = await _electron.launch({
    executablePath: process.argv[2],
    args: process.argv[2] ? [] : ['.'],
    env: { ...baseEnv, LECTERN_VSCODE_CLI: vscodeCli },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  await resizeWindow(app, page, 1440, 900);
  return page;
};

try {
  // Phase 1: VS Code NOT installed -> button and context menu entries stay completely hidden.
  {
    const page = await launch('none');
    const pane = page.locator('.desk-pane[data-view="primary"]');
    const side = page.locator('aside.side-panel');
    const filesBtn = pane.locator('.editor-actions').getByRole('button', { name: '浏览工作目录', exact: true });
    const row = p => side.locator(`.tree-row[data-entry-path="${p}"]`).filter({ visible: true });
    const contextMenu = page.locator('.context-menu:popover-open');

    await openKept(page, localSession.sessionId);
    await pane.getByText('src/app.ts:2', { exact: false }).first().waitFor();
    await filesBtn.click();
    await row('src').waitFor();

    assert.equal(await side.locator('.side-files .side-tools').getByRole('button', { name: '在 VS Code 中打开', exact: true }).count(), 0,
      'FilesTab hides VS Code button when VS Code is absent');
    await row('README.md').dispatchEvent('contextmenu', { button: 2 });
    await contextMenu.waitFor();
    assert.equal(await contextMenu.getByRole('menuitem', { name: '在 VS Code 中打开', exact: true }).count(), 0,
      'FileTree menu omits VS Code item when VS Code is absent');
    await page.keyboard.press('Escape');

    await row('src').click();
    await row('src/app.ts').waitFor();
    await row('src/app.ts').click();
    const drawer = side.locator('.artifact-drawer[data-artifact-path="src/app.ts"]:visible');
    await drawer.getByText('export const app = 1;').waitFor();
    assert.equal(await drawer.locator('.side-tools').getByRole('button', { name: '在 VS Code 中打开', exact: true }).count(), 0,
      'FileView hides VS Code button when VS Code is absent');
    await drawer.dispatchEvent('contextmenu', { button: 2 });
    await contextMenu.waitFor();
    assert.equal(await contextMenu.getByRole('menuitem', { name: '在 VS Code 中打开', exact: true }).count(), 0,
      'FileView menu omits VS Code item when VS Code is absent');
    await page.keyboard.press('Escape');

    await app.close();
    app = undefined;
  }

  // Phase 2: VS Code installed -> local + SSH + custom port mismatch checks.
  {
    const page = await launch(fakeCode);
    const pane = page.locator('.desk-pane[data-view="primary"]');
    const side = page.locator('aside.side-panel');
    const filesBtn = pane.locator('.editor-actions').getByRole('button', { name: '浏览工作目录', exact: true });
    const row = p => side.locator(`.tree-row[data-entry-path="${p}"]`).filter({ visible: true });
    const contextMenu = page.locator('.context-menu:popover-open');
    const closeAllSideTabs = async () => {
      const tabs = side.locator('.side-tabs .chat-tab');
      while (await tabs.count()) await tabs.first().locator('.chat-tab-close').click();
      await side.waitFor({ state: 'detached' });
    };

    // 2A. Local folder & files (FilesTab toolbar + FileTree context menu + FileView with & without cited line).
    await openKept(page, localSession.sessionId);
    await pane.getByText('src/app.ts:2', { exact: false }).first().waitFor();
    await filesBtn.click();
    await row('src').waitFor();

    const filesVsCodeBtn = side.locator('.side-files .side-tools').getByRole('button', { name: '在 VS Code 中打开', exact: true });
    await filesVsCodeBtn.waitFor();
    await page.screenshot({ path: path.join(output, 'files-tab.png') });
    await filesVsCodeBtn.click();
    let calls = await waitForCallCount(1);
    assert.deepEqual(calls[0].argv, [localFolder]);

    await row('README.md').dispatchEvent('contextmenu', { button: 2 });
    await contextMenu.getByRole('menuitem', { name: '在 VS Code 中打开', exact: true }).click();
    calls = await waitForCallCount(2);
    assert.deepEqual(calls[1].argv, [path.join(localFolder, 'README.md')]);

    await row('src').dispatchEvent('contextmenu', { button: 2 });
    await contextMenu.getByRole('menuitem', { name: '在 VS Code 中打开', exact: true }).click();
    calls = await waitForCallCount(3);
    assert.deepEqual(calls[2].argv, [path.join(localFolder, 'src')]);

    // Click cited link `src/app.ts:2` in assistant message -> FileView opens with line 2 -> opens with `--goto <file>:2`.
    await page.waitForFunction(() => document.querySelector('.message-assistant [data-file-path]')
      && !document.querySelector('.message-assistant [data-file-pending]'));
    await pane.locator('.message-assistant [data-file-path="src/app.ts"]').first().click();
    const appDrawer = side.locator('.artifact-drawer[data-artifact-path="src/app.ts"]:visible');
    await appDrawer.getByText('export const two = 2;').waitFor();
    await page.screenshot({ path: path.join(output, 'file-view.png') });
    await appDrawer.locator('.side-tools').getByRole('button', { name: '在 VS Code 中打开', exact: true }).click();
    calls = await waitForCallCount(4);
    assert.deepEqual(calls[3].argv, ['--goto', `${path.join(localFolder, 'src', 'app.ts')}:2`]);

    // Open README.md without line citation -> FileView context menu opens plain file path.
    await side.locator('.side-tabs .chat-tab').filter({ hasText: '文件' }).first().locator('.chat-tab-main').click();
    await row('README.md').click();
    const readmeDrawer = side.locator('.artifact-drawer[data-artifact-path="README.md"]:visible');
    await readmeDrawer.getByText('说明').waitFor();
    await readmeDrawer.dispatchEvent('contextmenu', { button: 2 });
    await contextMenu.getByRole('menuitem', { name: '在 VS Code 中打开', exact: true }).click();
    calls = await waitForCallCount(5);
    assert.deepEqual(calls[4].argv, [path.join(localFolder, 'README.md')]);

    await closeAllSideTabs();

    // 2B. SSH remote folder & file (including CJK + space path encoding).
    const expandFolder = async name => {
      const toggle = page.getByRole('button', { name: `展开 ${name}`, exact: true });
      if (await toggle.count()) await toggle.click();
    };
    await expandFolder('远程项目');
    await openKept(page, sshSession.sessionId);
    await pane.getByText('src/remote.ts', { exact: false }).first().waitFor();
    await filesBtn.click();
    await row('src').waitFor();

    const sshFilesVsCodeBtn = side.locator('.side-files .side-tools').getByRole('button', { name: '在 VS Code 中打开', exact: true });
    assert.match(await sshFilesVsCodeBtn.getAttribute('title'), /ControlMaster/);
    await sshFilesVsCodeBtn.click();
    calls = await waitForCallCount(6);
    assert.deepEqual(calls[5].argv, ['--folder-uri', `vscode-remote://ssh-remote+devbox${encodeRemote(remoteFolder)}`]);

    await row('notes.md').dispatchEvent('contextmenu', { button: 2 });
    await contextMenu.getByRole('menuitem', { name: '在 VS Code 中打开', exact: true }).click();
    calls = await waitForCallCount(7);
    assert.deepEqual(calls[6].argv, ['--file-uri', `vscode-remote://ssh-remote+devbox${encodeRemote(path.join(remoteFolder, 'notes.md'))}`]);

    await row('src').click();
    await row('src/remote.ts').waitFor();
    await row('src/remote.ts').click();
    const remoteDrawer = side.locator('.artifact-drawer[data-artifact-path="src/remote.ts"]:visible');
    await remoteDrawer.getByText('export const remote = true;').waitFor();
    await remoteDrawer.locator('.side-tools').getByRole('button', { name: '在 VS Code 中打开', exact: true }).click();
    calls = await waitForCallCount(8);
    assert.deepEqual(calls[7].argv, ['--file-uri', `vscode-remote://ssh-remote+devbox${encodeRemote(path.join(remoteFolder, 'src', 'remote.ts'))}`]);

    await closeAllSideTabs();

    // 2C. SSH custom port mismatch (`port: 2222` vs `ssh -G` port 22) -> shows error, never spawns VS Code.
    await expandFolder('端口不匹配项目');
    await openKept(page, sshPortSession.sessionId);
    await pane.getByText('index.ts', { exact: false }).first().waitFor();
    await filesBtn.click();
    await row('index.ts').waitFor();

    await side.locator('.side-files .side-tools').getByRole('button', { name: '在 VS Code 中打开', exact: true }).click();
    const toast = page.locator('.context-toast');
    await toast.waitFor();
    assert.match(await toast.innerText(), /2222.*22|~\/\.ssh\/config/);

    await row('index.ts').click();
    const portDrawer = side.locator('.artifact-drawer[data-artifact-path="index.ts"]:visible');
    await portDrawer.getByText('export const portTest = 2222;').waitFor();
    await portDrawer.locator('.side-tools').getByRole('button', { name: '在 VS Code 中打开', exact: true }).click();
    const alert = portDrawer.locator('.artifact-error[role="alert"]');
    await alert.waitFor();
    assert.match(await alert.innerText(), /2222/);
    assert.match(await alert.innerText(), /22/);

    await page.waitForTimeout(300);
    calls = await readCalls();
    assert.equal(calls.length, 8, 'port mismatch must not launch VS Code');
    assert.ok(calls.every(call => call.electronRunAsNode === null), 'ELECTRON_RUN_AS_NODE must be stripped');

    await app.close();
    app = undefined;
  }

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
  console.log('PASS: vscode-open-e2e verified hidden/local/SSH/port-mismatch flows');
} finally {
  try {
    await app?.close();
  } finally {
    privateServer.killAll();
    await rm(root, { recursive: true, force: true });
  }
}
