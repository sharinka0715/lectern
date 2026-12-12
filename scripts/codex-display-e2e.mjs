// npm run build && node scripts/codex-display-e2e.mjs [packaged-executable]
// How a Codex CLI conversation shows: a long saved one (300 turns cloned from a real codex turn, a /compact every 100,
// images, scripts/codex-matrix/big-history.mjs) opens at its newest turns, the turn rail lists the turns since the
// last compaction (most of them not loaded) with the compaction's line, a click on one not loaded reads up to it, and
// reading past the compaction extends the rail; Markdown (headings, lists, tables, code blocks) renders, HTML stays
// as written (Codex's instructions ask for Markdown, its terminal shows HTML as text); a long streamed reply shows
// whole; each reply ends with its time and how long it took; the search finds text in loaded turns. The installed
// codex runs in a sandbox (scripts/codex-matrix/) against the loopback fake service in a private tmux; no real model
// request; nothing reads the real ~/.codex. No step's conversation names another CLI.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { cliMentions } from './fixtures/agent-wording.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';
import { startFakeCodex } from './codex-matrix/fake-codex.mjs';
import { codexSandbox, findCodex, stopCodexServer } from './codex-matrix/sandbox.mjs';
import { writeBigHistory } from './codex-matrix/big-history.mjs';

const codex = findCodex();
if (!codex || process.platform === 'win32') { console.log('SKIP codex-display-e2e: codex is not installed'); process.exit(0); }
const paragraphs = tag => Array.from({ length: 30 }, (_, i) => `第 ${tag}.${i} 段：这是一段用来测试长回复的中文文字，包含 **加粗**、\`代码\` 和 English words ${tag}-${i}.`).join('\n\n');
const MD = ['## MD-HEADING', '', '**Summary**', '- first point with `src/a.ts`', '- second point', '', '| Item | Note |', '| --- | --- |',
  '| A | line one<br>line two |', '', '```ts', 'export const answer = 42;', '```', '', 'Vec<String> and <b>kept</b> as written. MD-END'].join('\n');
const plans = {
  md: [{ text: MD, phase: 'final_answer' }],
  long: [{ chunks: [{ text: paragraphs('A') }, { text: '\n\nMIDDLE-SENTINEL-REPLY\n\n', delay: 400 }, { text: paragraphs('B') + '\n\nLONG-REPLY-END', delay: 400 }], phase: 'final_answer' }],
  slow: [{ chunks: [{ text: 'slow one\n' }, { text: 'slow two\n', delay: 2500 }, { text: 'slow three', delay: 2500 }], phase: 'final_answer' }],
};
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-codex-display-')));
const fake = await startFakeCodex({ plans });
await mkdir(path.join(root, 'sandbox'));
const sandbox = codexSandbox({ fake, binary: codex, root: path.join(root, 'sandbox') });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile');
let app;
const step = name => console.log(`STEP ${name}`);
try {
  await mkdir(profile, { recursive: true });
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(codex, path.join(sandbox.home, '.local', 'bin', 'codex'));
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([{ id: 'cx', name: 'cx 项目', kind: 'local', cwd: sandbox.work, agent: 'codex' }]));
  // A saved conversation of Codex's own (codex exec: in its database and named), then its long history in a later file
  // of the same thread (the newest file is the thread's). Not synchronously: the fake answering it runs in this process.
  // (codex exec reads a prompt's rest from a stdin that is not a terminal: it is closed.)
  await new Promise((resolve, reject) => execFile(codex, ['exec', '--skip-git-repo-check', 'seed prompt'], { cwd: sandbox.work, env: sandbox.launchEnv, timeout: 60000 },
    error => error ? reject(error) : resolve()).stdin.end());
  const seeded = sandbox.rollouts().at(-1), thread = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/.exec(seeded)?.[1];
  assert.ok(thread, seeded);
  // The first read is the last 2 MiB from a turn's start: these sizes leave it about 150–220 KB (several turns) before
  // the compaction at 200 whatever the folder's path (each turn names it; at 200_000-byte images a macOS /private/tmp
  // path left it ~20 KB before, a longer one after it, and the rail then rightly ends at 200: 99 turns).
  writeBigHistory({ codexHome: sandbox.codexHome, thread, cwd: sandbox.work, turns: 300, compactEvery: 100, imageEvery: 25, imageBytes: 150_000, start: Date.now() + 120_000 });
  const host = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:OPENAI_|CODEX_|AZURE_OPENAI_|TMUX$|TMUX_PANE$|SSL_CERT_)/.test(key)));
  const env = { ...host, ...privateServer.env, ...sandbox.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0',
    LECTERN_LOG_DIR: path.join(root, 'diagnostics') };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await resizeWindow(app, page, 1400, 900).catch(() => {});
  await showAgentView(page, 'Codex');
  const input = page.locator('form.composer textarea');
  const ready = (timeout = 30000) => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); }, null, { timeout });
  const assistant = page.locator('article.message-assistant:not([data-leaving])');
  const waitReply = (needle, timeout = 30000) => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving]):not([data-source="preview"])')]
    .some(el => el.innerText.includes(text)), needle, { timeout });
  const send = async text => { await ready(); await input.fill(text); await page.locator('form.composer .send-button').click(); };
  const rail = () => page.locator('.desk-pane[data-view="primary"] .turn-rail');
  const railShape = () => page.evaluate(() => {
    const element = document.querySelector('.desk-pane[data-view="primary"] .turn-rail');
    if (!element) return { turns: 0, unloaded: 0, lines: [] };
    const dots = [...element.querySelectorAll('.turn-dot')].map(item => parseFloat(item.style.top));
    const lines = [...element.querySelectorAll('.turn-compact:not(.hovered)')].map(item => parseFloat(item.style.top)).sort((a, b) => a - b);
    return { turns: dots.length, unloaded: element.querySelectorAll('.turn-dot.unloaded').length, lines: lines.map(at => dots.filter(dot => dot < at).length) };
  });
  const waitRail = async (turns, timeout = 30000) => {
    const end = Date.now() + timeout;
    for (let shape = await railShape(); ; shape = await railShape()) {
      if (shape.turns === turns) return shape;
      if (Date.now() > end) throw new Error(`rail: ${JSON.stringify(shape)}, wanted ${turns} turns`);
      await page.waitForTimeout(250);
    }
  };
  const lastTiming = () => assistant.locator('.turn-timing').last().evaluate(element => ({ text: element.textContent, title: element.getAttribute('title') ?? element.getAttribute('data-tip-detail') ?? '' }));
  const ownWords = async where => assert.deepEqual(await cliMentions(page, ['Claude', 'Antigravity']), [], `no other CLI named in the Codex conversation (${where})`);
  const tmux = (...args) => { try { return privateServer.tmux(...args); } catch { return ''; } };
  const dump = async error => {
    console.error('FAILED', error?.message ?? error);
    const id = tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-codex-/.test(line))?.split(' ')[0];
    console.error('PANE\n' + (id ? tmux('capture-pane', '-p', '-t', id) : '(none)').split('\n').filter(l => l.trim()).slice(-20).join('\n'));
    console.error('RAIL', JSON.stringify(await railShape().catch(() => null)));
    // The app's own record of the turn scan and of what failed (no content: LECTERN_DIAGNOSTIC_CONTENT=0), for a CI log.
    const logs = path.join(root, 'diagnostics');
    const lines = (await Promise.all((await readdir(logs).catch(() => [])).map(name => readFile(path.join(logs, name), 'utf8').catch(() => ''))))
      .join('\n').split('\n').filter(line => /turn_index|"level":"(error|warn)"/.test(line));
    console.error('DIAGNOSTICS\n' + lines.slice(-30).map(line => line.slice(0, 600)).join('\n'));
    await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
  };
  try {
    step('a long saved conversation opens at its newest turn; the rail lists the turns since the last compaction, most not loaded');
    const row = page.locator(`.session-row[data-session-id="${thread}"]`);
    await row.waitFor({ timeout: 30000 });
    await row.click();
    await waitReply('回复 299');
    // The first read (the rollout's last 2 MiB, from a turn's start) reaches back to the compaction at turn 200 or past
    // it: the rail goes on with the scan to the one before, at 100 (turns 101–299 but 200, the older ones not loaded),
    // a line at each.
    const first = await waitRail(198);
    assert.ok(first.unloaded >= 50 && first.unloaded <= 99, `the older ones from the scan: ${JSON.stringify(first)}`);
    assert.deepEqual(first.lines, [0, 99], 'the compactions at 100 and 200');
    const dot = rail().locator('.turn-dot').first(), box = await dot.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const card = rail().locator('.turn-card');
    await card.waitFor();
    assert.match(await card.locator('.turn-card-prompt').textContent(), /^问题 101：/);
    assert.match(await card.locator('.turn-card-reply').textContent(), /回复 101/);
    await ownWords('the saved conversation');

    step('a saved reply\'s Markdown: bold, a list, a code block; each reply ends with its time');
    const newest = assistant.filter({ hasText: '回复 299' }).last();
    const parts = await newest.evaluate(element => ({ bold: [...element.querySelectorAll('strong')].map(node => node.textContent), items: element.querySelectorAll('li').length,
      code: element.querySelector('pre code')?.textContent ?? '' }));
    assert.ok(parts.bold.includes('回复 299'), JSON.stringify(parts));
    assert.equal(parts.items, 2);
    assert.match(parts.code, /export const turn299 = 299;/);
    assert.match(await newest.locator('.turn-timing').textContent(), /用时/);

    step('clicking a turn not loaded reads the history up to it and shows its prompt');
    await dot.click();
    await page.locator('article.message-user:not([data-leaving])', { hasText: '问题 101：' }).first().waitFor({ timeout: 30000 });
    await page.waitForFunction(() => {
      const viewport = document.querySelector('.desk-pane[data-view="primary"] .conversation-scroll');
      const message = [...viewport.querySelectorAll('article.message-user')].find(element => element.textContent.includes('问题 101：'));
      if (!message) return false;
      const top = message.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      return top >= -2 && top < viewport.clientHeight / 2;
    }, null, { timeout: 15000 });

    step('reading past the compaction at 100: the rail goes on to the start, the two lines where they were');
    // The page read for turn 101 may stop at its start: reading on (the top of the conversation) goes past it.
    for (let attempt = 0; attempt < 20 && (await railShape()).turns < 298; attempt++) {
      await page.evaluate(() => { const viewport = document.querySelector('.desk-pane[data-view="primary"] .conversation-scroll'); viewport.scrollTop = 0; });
      await page.waitForTimeout(500);
    }
    const all = await waitRail(298, 30000);
    // (The turns before the read pages come from the scan, to the start: no compaction above them.)
    assert.deepEqual(all.lines, [100, 199], JSON.stringify(all));

    step('the search finds text in the loaded turns and goes to it');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+F' : 'Control+F');
    const search = page.locator('.conversation-search input[type="search"], .conversation-search input').first();
    await search.fill('回复 250');
    await page.waitForFunction(() => /\d/.test(document.querySelector('.conversation-search-count')?.textContent ?? ''), null, { timeout: 15000 });
    assert.doesNotMatch(await page.locator('.conversation-search-count').textContent(), /^0/);
    await page.keyboard.press('Escape');

    step('a new chat: Markdown as Markdown, HTML as written');
    await page.getByRole('button', { name: '在 cx 项目 新建对话' }).click();
    await send('markdown please cx:md');
    await waitReply('MD-END', 40000);
    const md = assistant.filter({ hasText: 'MD-END' }).last();
    const shown = await md.evaluate(element => ({ heading: element.querySelector('h2')?.textContent, rows: element.querySelectorAll('tbody tr').length,
      code: element.querySelector('pre code')?.textContent ?? '', cell: element.querySelector('tbody td:last-child')?.textContent ?? '', bold: element.querySelectorAll('b').length, text: element.innerText }));
    assert.deepEqual([shown.heading, shown.rows, shown.bold], ['MD-HEADING', 1, 0], JSON.stringify(shown));
    assert.match(shown.code, /export const answer = 42;/);
    assert.match(shown.cell, /line one<br>line two/, 'HTML stays as written, as Codex\'s own terminal shows it');
    assert.match(shown.text, /Vec<String> and <b>kept<\/b> as written/);
    await ownWords('the Markdown reply');

    step('a long streamed reply shows whole, with its time');
    await send('long please cx:long');
    await waitReply('LONG-REPLY-END', 45000);
    const long = assistant.filter({ hasText: 'LONG-REPLY-END' }).last();
    assert.match(await long.innerText(), /第 A\.29 段[\s\S]*MIDDLE-SENTINEL-REPLY[\s\S]*第 B\.0 段[\s\S]*LONG-REPLY-END/);

    step('a slowly streamed reply shows when it ended and the seconds it took');
    await send('slow please cx:slow');
    await waitReply('slow three', 30000);
    await assistant.filter({ hasText: 'slow three' }).locator('.turn-timing').waitFor({ timeout: 15000 });
    const timing = await lastTiming();
    const seconds = Number(/用时 (\d+)秒/.exec(timing.text)?.[1]);
    console.log(`TIMING ${timing.text} | ${timing.title.replace(/\n/g, ' | ')}`);
    assert.ok(seconds >= 4 && seconds <= 15, `took ${timing.text}`);
    // Codex records a turn's time from its start to its end, the waits for approvals and answers in it.
    assert.match(timing.title, /^结束于 /);
    assert.match(timing.title, /含等你确认权限或回答问题的时间/);
    await ownWords('the timing');
  } catch (error) { await dump(error); throw error; }
  console.log(JSON.stringify({ ok: true, steps: ['saved long conversation and rail', 'saved Markdown and time', 'unloaded turn', 'past the compaction', 'search', 'Markdown and HTML', 'long reply', 'timing'] }));
} finally {
  await app?.close().catch(() => {});
  await stopCodexServer(privateServer);
  await sandbox.remove();
  await fake.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
