// Run after npm run build. An optional first argument selects a packaged Electron executable.
// "更新说明" beside the sidebar version lists every version newest first, with
// numbered features and fixes, and marks the running version.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';

const profile = await mkdtemp(path.join(tmpdir(), 'lectern-release-notes-'));
const env = { ...process.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE; delete env.LECTERN_DEV_URL;
const { version } = JSON.parse(await readFile('package.json', 'utf8'));
let app;
try {
  const executablePath = process.argv[2];
  // Windows has no demo (its conversation is a local tmux session): a fresh profile there.
  const demo = process.platform === 'win32' ? [] : ['--demo'];
  app = await _electron.launch({ executablePath, args: executablePath ? demo : ['.', ...demo], env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  // The version is shown at the very bottom of the activity bar and in the release notes button's hover card.
  await page.locator(`.activity-bar [data-tip-detail$="v${version}"]`).waitFor();
  const versionBadge = page.locator('.activity-bar .activity-bar-version');
  assert.equal((await versionBadge.innerText()).trim(), `v${version}`, 'activity bar displays the version at the bottom');
  const [notesBox, versionBox] = await Promise.all([
    page.locator('.activity-bar').getByRole('button', { name: '更新说明', exact: true }).boundingBox(),
    versionBadge.boundingBox(),
  ]);
  assert.ok(notesBox && versionBox && versionBox.y >= notesBox.y + notesBox.height - 1, 'version sits below the bottom buttons');
  await versionBadge.click();
  const dialog = page.getByRole('dialog', { name: '更新说明' });
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '更新说明', exact: true }).click();
  await dialog.waitFor();
  const headings = await dialog.locator('.release-note h3').allTextContents();
  // At most one pending entry (next release, version not bumped yet) may precede it.
  const index = headings.indexOf(`v${version}当前版本`);
  assert.ok(index === 0 || (index === 1 && /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?待发布$/.test(headings[0])), 'the running version comes first, after at most one pending release, and is marked');
  const current = dialog.locator('.release-note').nth(index);
  // Features, behaviour changes, then fixes; a version shows only the kinds it lists
  // (a bug-fix release has no features).
  const kinds = ['新功能', '变化', '问题修复'];
  const sections = await current.locator('h4').allTextContents();
  assert.ok(sections.length > 0 && sections.every((kind, i) => kinds.includes(kind) && (i === 0 || kinds.indexOf(kind) > kinds.indexOf(sections[i - 1]))),
    sections.join(','));
  assert.ok(await current.locator('ol').first().locator('li').count() > 0);
  assert.equal(await current.locator('ol').first().evaluate(list => getComputedStyle(list.querySelector('li')).listStyleType), 'decimal', 'numbered');
  await mkdir(path.resolve('test-results'), { recursive: true });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.resolve('test-results', 'release-notes.png') });
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  // UI v3: a short window. The dialog itself is the scroll box; its title bar and action bar stay at its edges while
  // the body scrolls, the dialog (not its close button) has the focus, and a click outside closes these read-only ones.
  await resizeWindow(app, page, 1100, 600);
  /** The title bar's top and the action bar's bottom (if any) against the dialog's, scrolled to the end. */
  const bars = locator => locator.evaluate(async box => {
    box.scrollTop = box.scrollHeight;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const edge = box.getBoundingClientRect(), header = box.querySelector(':scope > .modal-header').getBoundingClientRect();
    const footer = box.querySelector(':scope > .modal-footer')?.getBoundingClientRect();
    return { scrolls: box.scrollHeight > box.clientHeight + 40, top: Math.abs(header.top - edge.top), bottom: footer && Math.abs(footer.bottom - edge.bottom),
      focused: document.activeElement === box };
  });
  /** A click on the backdrop beside the dialog. */
  const outside = async () => { const view = page.viewportSize() ?? await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    await page.mouse.click(view.width - 8, Math.round(view.height / 2)); };
  await page.getByRole('button', { name: '更新说明', exact: true }).click();
  await dialog.waitFor();
  const notes = await bars(dialog);
  assert.ok(notes.scrolls && notes.top <= 1 && notes.focused, `release notes: the title stays at the top while the notes scroll (${JSON.stringify(notes)})`);
  await outside();
  await dialog.waitFor({ state: 'detached' });

  // The guide: groups of sections with contents at the left; an entry scrolls to its section and is marked.
  await page.locator('.activity-bar').getByRole('button', { name: '使用说明', exact: true }).click();
  const guide = page.getByRole('dialog', { name: '使用说明' });
  await guide.waitFor();
  assert.equal(await guide.locator('.help-sections > section').count(), 12, 'twelve sections');
  assert.equal(await guide.locator('.help-toc button').count(), 12, 'each in the contents');
  assert.ok(await guide.locator('.help-rows kbd').count() > 10, 'keys drawn as key caps');
  const help = await bars(guide);
  assert.ok(help.scrolls && help.top <= 1 && help.bottom <= 1 && help.focused, `guide: title and action bars stay at the edges (${JSON.stringify(help)})`);
  await guide.evaluate(box => { box.scrollTop = 0; });
  const entry = guide.locator('.help-toc button', { hasText: '远程机器' });
  await entry.click();
  await page.waitForFunction(() => {
    const box = document.querySelector('.help-modal'), section = box?.querySelector('[data-section="remote"]');
    if (!box || !section) return false;
    const below = section.getBoundingClientRect().top - box.querySelector(':scope > .modal-header').getBoundingClientRect().bottom;
    return below >= -2 && below < 40;
  });
  assert.equal(await entry.getAttribute('aria-current'), 'true', 'the entry of the section shown is current');
  await page.screenshot({ path: path.resolve('test-results', 'user-guide.png') });
  await outside();
  await guide.waitFor({ state: 'detached' });
  console.log('PASS: release notes list every version newest first with numbered features and fixes; the running version is marked; dialog bars stay put, the guide\'s contents scroll to their sections, and both close with a click outside.');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
