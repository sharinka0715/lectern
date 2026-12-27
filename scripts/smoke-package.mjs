import assert from 'node:assert/strict';
import { _electron } from './fixtures/electron.mjs';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { packagedExecutable } from './package-executable.mjs';

// The argument is the packaged executable, or electron-builder's output directory
// (e.g. test-results/package) in which the unpacked app for this platform is found.
const argument = process.argv[2];
if (!argument) throw new Error('Usage: node scripts/smoke-package.mjs <app-executable | electron-builder output directory>');
const executablePath = await packagedExecutable(argument);
console.log(`Smoke test: ${executablePath}`);
// Windows connects only over SSH: its first-run screen has no local-folder actions.
const sshOnly = process.platform === 'win32';
const profile = await mkdtemp(path.join(tmpdir(), 'lectern-package-smoke-'));
const env = { ...process.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
let app;
try {
  app = await _electron.launch({ executablePath, args: [], env });
  const page = await app.firstWindow();
  // A fresh profile opens on the first-run actions.
  await page.getByRole('button', { name: sshOnly ? '添加SSH远程连接' : '添加本机文件夹', exact: true }).waitFor();
  const native = await app.evaluate(({ app, Menu, nativeImage }) => ({
    packaged: app.isPackaged,
    locale: app.getLocale(),
    menus: Menu.getApplicationMenu()?.items.map(item => item.label),
    icon: nativeImage.createFromPath(process.resourcesPath + '/lectern.png').getSize(),
  }));
  assert.equal(native.packaged, true);
  assert.equal(native.locale, 'zh-CN');
  assert.equal(native.icon.width, 512);
  for (const title of ['文件', '编辑', '显示', '窗口', '帮助']) assert.ok(native.menus.includes(title));
  assert.equal(await page.evaluate(() => navigator.language), 'zh-CN');
  if (process.platform !== 'darwin') await page.waitForFunction(() => document.querySelector('.titlebar-mark')?.naturalWidth > 0);
  await app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu().items.find(item => item.label === '帮助').submenu.items.find(item => item.label === '使用说明').click();
  });
  await page.getByRole('dialog', { name: '使用说明' }).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  // app.asar holds the bundles and their licences only: no node_modules, no source maps.
  const contents = await app.evaluate(({ app }) => {
    const fs = process.getBuiltinModule('node:fs');
    const root = app.getAppPath(), listed = [];
    const walk = folder => { for (const entry of fs.readdirSync(`${root}/${folder}`, { withFileTypes: true }))
      entry.isDirectory() ? walk(`${folder}/${entry.name}`) : listed.push(`${folder}/${entry.name}`); };
    walk('dist');
    return { top: fs.readdirSync(root).sort(), maps: listed.filter(file => file.endsWith('.map')),
      licences: listed.filter(file => file.endsWith('/third-party-licenses.txt')).sort() };
  });
  assert.deepEqual(contents, { top: ['dist', 'package.json'], maps: [],
    licences: ['dist/main/third-party-licenses.txt', 'dist/renderer/third-party-licenses.txt'] });
  await mkdir('test-results', { recursive: true });
  if (!sshOnly) {
    await page.getByRole('button', { name: '添加本机文件夹', exact: true }).click();
    await page.getByRole('textbox', { name: '工作目录', exact: true }).fill('/home/developer/project');
    await page.screenshot({ path: 'test-results/packaged-workspace-dialog.png' });
    await page.keyboard.press('Escape');
  }
  await page.getByRole('button', { name: '添加SSH远程连接', exact: true }).click();
  await page.getByRole('region', { name: '设置', exact: true }).getByLabel('SSH 主机', { exact: true }).fill('devbox');
  await page.getByRole('button', { name: '关闭设置', exact: true }).click();
  // Do not save or connect: packaging validation must not reach a real machine.
  assert.equal(await page.evaluate(async () => (await window.desktop.listWorkspaces()).length), 0);
  // With no conversations running, an explicit quit exits immediately.
  const exited = new Promise(resolve => app.process().once('exit', resolve));
  await app.evaluate(({ app }) => { app.quit(); });
  await Promise.race([exited, new Promise((_, reject) => setTimeout(() => reject(new Error('Lectern did not quit')), 20_000))]);
  console.log('PASS: packaged Chinese menus, app icon, isolated renderer, app.asar contents, onboarding, SSH workspace form, and explicit quit.');
} finally {
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
