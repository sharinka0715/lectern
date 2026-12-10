// npm run build && node scripts/agy-transcript-e2e.mjs [packaged-executable]
// Antigravity CLI conversations read like Claude Code's: the turn rail of a long saved conversation lists the turns
// not loaded yet (the target's scan of agy's transcript), back to the nearest compaction, and past it once older
// history is read (a rewound branch never counts); clicking an unloaded turn reads the history up to it. Each reply
// shows when it ended and how long it took (also a stopped one), a reply longer than agy keeps in its transcript shows
// whole (src/agy/truncation.ts), and an answered question leaves a card with what was picked, typed in or skipped. The installed agy (AGY_BIN, PATH or ~/.local/bin) in an isolated HOME, a loopback fake
// model gateway (scripts/agy-matrix/fake-gateway.mjs) and a private tmux; nothing reads the real ~/.gemini.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { appendFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { refreshFolderUntil } from './fixtures/sidebar-refresh.mjs';
import { startGateway } from './agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from './agy-matrix/sandbox.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';

const agy = findAgy();
if (!agy) { console.log('SKIP agy-transcript-e2e: agy is not installed'); process.exit(0); }
const ask = questions => ({ calls: [{ name: 'ask_question', args: { questions } }] });
const plans = {
  ASKTWO: [ask([{ question: 'Which size?', options: ['Small', 'Large'] }, { question: 'Which shape?', options: ['Round', 'Square'] }]), { text: 'Got both.' }],
  SKIPQ: [ask([{ question: 'Skip me?', options: ['Yes', 'No'] }]), { text: 'After skip.' }],
  HOLD: [{ chunks: [{ text: 'Starting a slow reply…\n' }, { text: 'never shown', delay: 60000 }] }],
  // About 4.5 seconds from the prompt to the end of the reply; agy's transcript says only when the step started.
  SLOW: [{ chunks: [{ text: 'slow one\n', delay: 1500 }, { text: 'slow two', delay: 3000 }] }],
  // About 9 KB: agy's transcript keeps its first and last 2 KB ("<truncated N bytes>" between); its database has it all.
  // HTML as Gemini models write it: line breaks in table cells, a few inline tags, a folded block.
  HTML: [{ text: '| 项目 | 说明 |\n| --- | --- |\n| A | 第一行<br>第二行 |\n\nH<sub>2</sub>O 与 <b>粗体</b>、Vec<String>\n\n<details>\n<summary>HTML-SUMMARY</summary>\n\n折叠的内容\n\n</details>\n\nHTML-END' }],
  LONG: [{ chunks: [{ text: longParagraphs('A') }, { text: '\n\nMIDDLE-SENTINEL-REPLY\n\n', delay: 300 }, { text: longParagraphs('B') + '\n\nLONG-REPLY-END', delay: 300 }] }],
  // Work before an answer (read_file asks no permission): a quick first step, a slow second one, a slow answer. The path
  // is set once the folder is known.
  FOLDWORK: [{ chunks: [{ text: 'FOLD-NARRATION-ONE reading the notes.' }], calls: [{ name: 'read_file', args: { Path: '' } }] },
    { chunks: [{ text: 'FOLD-NARRATION-TWO checking them again.\n', delay: 2500 }, { text: 'Still checking.', delay: 2500 }],
      calls: [{ name: 'update_steps', args: { steps: [{ title: 'Read the notes', status: 'in_progress' }] } }, { name: 'read_file', args: { Path: '' } }] },
    { chunks: [{ text: 'FOLD-ANSWER-START the notes say hello.\n\n', delay: 2500 }, { text: 'Second line of the answer.\n\nFOLD-ANSWER-END', delay: 4000 }] }],
  // Keeping agy's step list is no work: a turn that only does that folds nothing, as one with no tool call.
  STEPSONLY: [{ text: 'STEPSONLY-NARRATION planning.', calls: [{ name: 'update_steps', args: { steps: [{ title: 'Plan it', status: 'done' }] } }] },
    { text: 'STEPSONLY-ANSWER planned.' }],
};
function longParagraphs(tag) {
  return Array.from({ length: 30 }, (_, i) => `第 ${tag}.${i} 段：这是一段用来测试长回复的中文文字，包含 **加粗**、\`代码\` 和 English words ${tag}-${i}.`).join('\n\n');
}

/** 300 turns appended to a saved conversation as agy writes them, from step `first` on: the last 100 with a large tool
 * result each (the first read, the transcript's last 2 MiB, holds only some of them), /compact after turn 120, and at
 * turn 160 a rewind to two prompts back (agy appends the new branch with the step indices again; 158 and 159 stay in
 * the file, abandoned). */
function history(first) {
  const lines = [], promptSteps = [];
  let index = first;
  const time = () => new Date(Date.now() - 3_600_000 + lines.length * 2000).toISOString().replace(/\.\d+Z$/, 'Z');
  const push = (head, body) => lines.push(JSON.stringify({ step_index: index++, ...head, created_at: time(), ...body }));
  const model = { model: 'gemini-fake', input_tokens: 12000, cache_read_tokens: 0, output_tokens: 5 };
  const prompt = text => { promptSteps.push(index); push({ source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE' },
    { content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: ${time()}.\n</ADDITIONAL_METADATA>` }); };
  const reply = (content, calls) => push({ source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE' }, { ...model, content, ...(calls && { tool_calls: calls }) });
  for (let i = 0; i < 300; i++) {
    if (i === 160) index = promptSteps.at(-2);
    prompt(`问题 ${i}：请看一下这一轮。`);
    if (i >= 200) {
      reply(`先看日志 ${i}`, [{ name: 'run_command', args: { CommandLine: '"cat big.log"', toolSummary: '"Read the log"' } }]);
      push({ source: 'MODEL', type: 'GENERIC', status: 'DONE' }, { content: `Created At: 2026-12-09T10:00:00+08:00\nCompleted At: 2026-12-09T10:00:02+08:00\nCommand exited with code 0.\n\nCommand output:\n${'日志行\r\n'.repeat(3000)}` });
    }
    reply(`回复 ${i}：这是一段普通的回复。`);
    if (i === 120) { prompt('/compact'); push({ source: 'SYSTEM', type: 'CHECKPOINT', status: 'DONE' }, { ...model, content: '# Resuming from a compaction\n\nSummary.' }); }
  }
  return lines.join('\n') + '\n';
}

const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-agy-transcript-')));
const gateway = await startGateway({ plans });
const sandbox = agySandbox({ gatewayPort: gateway.port, root });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile'), folder = sandbox.folder('agy-project').path;
// Screenshots of the rail and the answer cards, for a look.
const output = path.resolve('test-results', 'agy-transcript-' + Date.now());
await mkdir(output, { recursive: true });
sandbox.trust([folder]);
await writeFile(path.join(folder, 'notes.txt'), 'hello from the notes\n');
for (const step of plans.FOLDWORK) for (const call of step.calls ?? []) call.args.Path = path.join(folder, 'notes.txt');
let app;
const step = name => console.log(`STEP ${name}`);
try {
  await mkdir(profile, { recursive: true });
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(agy, path.join(sandbox.home, '.local', 'bin', 'agy'));
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([{ id: 'agy', name: 'agy 项目', kind: 'local', cwd: folder, agent: 'agy' }]));
  // A saved conversation of agy's own (headless -p, listed in its index), then its long history. Not synchronously:
  // the gateway answering it runs in this process.
  await promisify(execFile)(agy, ['-p', 'seed prompt'], { cwd: folder, env: { ...process.env, ...sandbox.env }, timeout: 60000 });
  const brain = path.join(sandbox.state, 'brain'), [saved] = await readdir(brain);
  const transcript = path.join(brain, saved, '.system_generated', 'logs', 'transcript.jsonl');
  const seeded = (await readFile(transcript, 'utf8')).trim().split('\n');
  await appendFile(transcript, history(JSON.parse(seeded.at(-1)).step_index + 1));

  const env = { ...privateServer.env, ...sandbox.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_LOG_DIR: path.join(root, 'diagnostics') };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await resizeWindow(app, page, 1400, 900).catch(() => {});
  await showAgentView(page, 'Antigravity');
  const input = page.locator('form.composer textarea');
  const ready = (timeout = 30000) => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); }, null, { timeout });
  const assistant = page.locator('article.message-assistant:not([data-leaving])');
  const waitReply = async (needle, timeout = 30000) => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')].some(el => el.innerText.includes(text)), needle, { timeout });
  const send = async text => { await ready(); await input.fill(text); await page.locator('form.composer .send-button').click(); };
  const rail = () => page.locator('.desk-pane[data-view="primary"] .turn-rail');
  /** The rail: its turns, how many are not loaded, and each compaction's line as the number of turns above it. */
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
  /** The timing under the last reply that has one: its text and hover. */
  const lastTiming = () => assistant.locator('.turn-timing').last().evaluate(element => ({ text: element.textContent, title: element.getAttribute('title') }));
  const tmux = (...args) => { try { return privateServer.tmux(...args); } catch { return ''; } };
  const dump = async error => {
    console.error('FAILED', error?.message ?? error);
    const id = tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-agy-/.test(line))?.split(' ')[0];
    console.error('PANE\n' + (id ? tmux('capture-pane', '-p', '-t', id) : '(none)').split('\n').filter(l => l.trim()).slice(-20).join('\n'));
    console.error('RAIL', JSON.stringify(await railShape().catch(() => null)));
    await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
  };
  try {
    step('a long saved conversation: the rail lists the turns since the last compaction, most of them not loaded');
    const row = page.locator(`.session-row[data-session-id="${saved}"]`);
    await refreshFolderUntil(page, 'agy', row);
    await row.click();
    await waitReply('回复 299');
    // Turns 121–299 of the selected branch: not 158 and 159 (rewound), nor /compact, nor what came before it.
    const first = await waitRail(177);
    assert.ok(first.unloaded > 50 && first.unloaded < 177, `most of them from the scan: ${JSON.stringify(first)}`);
    assert.deepEqual(first.lines, [0], 'the compaction above them');
    const dot = rail().locator('.turn-dot').first(), box = await dot.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const card = rail().locator('.turn-card');
    await card.waitFor();
    assert.equal(await card.locator('.turn-card-prompt').textContent(), '问题 121：请看一下这一轮。');
    assert.equal(await card.locator('.turn-card-reply').textContent(), '回复 121：这是一段普通的回复。');
    await page.screenshot({ path: path.join(output, 'rail.png') });

    step('clicking a turn not loaded reads the history up to it and shows its prompt');
    await dot.click();
    const prompt = page.locator('article.message-user:not([data-leaving])', { hasText: '问题 121：' });
    await prompt.waitFor({ timeout: 30000 });
    await page.waitForFunction(() => {
      const viewport = document.querySelector('.desk-pane[data-view="primary"] .conversation-scroll');
      const message = [...viewport.querySelectorAll('article.message-user')].find(element => element.textContent.includes('问题 121：'));
      if (!message) return false;
      const top = message.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
      return top >= -2 && top < viewport.clientHeight / 2;
    }, null, { timeout: 15000 });

    step('the page read reached past the compaction: the rail goes on to the start, with its line between');
    // At least a page of the usual size is read (3 MiB): here all of the history before it.
    const all = await waitRail(299);
    assert.deepEqual(all.lines, [122], 'the seed prompt and turns 0–120 above it');
    assert.equal(all.unloaded, 0);
    // agy's database has the seed turn's steps, not the appended ones: only the seed reply has its end time and duration.
    assert.match(await assistant.filter({ hasText: 'REPLY to: seed prompt' }).locator('.turn-timing').textContent(), /用时 \d+秒/);
    assert.equal(await assistant.filter({ hasText: '回复 299：' }).locator('.turn-timing').count(), 0, 'no time made up for a turn whose end is not known');
  } catch (error) { await dump(error); throw error; }
  try {
    step('a new chat: a slowly streamed reply shows when it ended and the seconds it took');
    await page.getByRole('button', { name: '在 agy 项目 新建对话' }).click();
    await send('SLOW please');
    await waitReply('slow two');
    await assistant.filter({ hasText: 'slow two' }).locator('.turn-timing').waitFor({ timeout: 15000 });
    const timing = await lastTiming();
    const seconds = Number(/用时 (\d+)秒/.exec(timing.text)?.[1]);
    console.log(`TIMING ${timing.text} | ${timing.title.replace(/\n/g, ' | ')}`);
    assert.ok(seconds >= 4 && seconds <= 15, `took ${timing.text}`);
    assert.match(timing.title, /^结束于 /);
    assert.doesNotMatch(timing.title, /Claude Code/, 'agy records no time without the waits');

    step('a reply longer than agy keeps in its transcript shows whole: the middle comes back from its database');
    await send('LONG please');
    await page.waitForFunction(() => [...document.querySelectorAll('article.message-assistant:not([data-leaving]):not([data-source="preview"])')]
      .some(element => element.innerText.includes('LONG-REPLY-END')), null, { timeout: 45000 });
    const long = assistant.filter({ hasText: 'LONG-REPLY-END' }).last();
    const text = await long.innerText();
    assert.match(text, /第 A\.29 段[\s\S]*MIDDLE-SENTINEL-REPLY[\s\S]*第 B\.0 段[\s\S]*LONG-REPLY-END/);
    assert.doesNotMatch(text, /<truncated|省去了/);
    // On screen once its fade-in is over: its text and every element up to the message are opaque and visible.
    const middle = () => long.evaluate(element => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) if (node.textContent.includes('MIDDLE-SENTINEL-REPLY')) {
        const chain = [];
        for (let at = node.parentElement; at && at !== element.parentElement; at = at.parentElement) {
          const style = getComputedStyle(at);
          chain.push(`${at.tagName.toLowerCase()}.${[...at.classList].join('.')} opacity=${style.opacity} visibility=${style.visibility} display=${style.display} animations=${at.getAnimations().length}`);
        }
        return { visible: node.parentElement.checkVisibility({ opacityProperty: true, visibilityProperty: true }), chain };
      }
      return { visible: false, chain: ['no text node'] };
    });
    let seen = await middle();
    for (const end = Date.now() + 5000; !seen.visible && Date.now() < end; seen = await middle()) await page.waitForTimeout(250);
    assert.ok(seen.visible, `the middle is on screen: ${seen.chain.join(' < ')}`);

    step('HTML in a reply shows as its elements; an unknown tag stays as written');
    await send('HTML please');
    // The transcript's reply, not the screen's preview of it.
    await page.waitForFunction(() => [...document.querySelectorAll('article.message-assistant:not([data-leaving]):not([data-source="preview"])')]
      .some(element => element.innerText.includes('HTML-END') && element.querySelector('details')), null, { timeout: 45000 });
    const html = assistant.filter({ hasText: 'HTML-END' }).last();
    const shown = await html.evaluate(element => ({
      cell: element.querySelector('td:last-child')?.innerHTML ?? '',
      sub: element.querySelector('sub')?.textContent, bold: [...element.querySelectorAll('strong')].map(node => node.textContent),
      summary: element.querySelector('details > summary')?.textContent, text: element.innerText,
    }));
    assert.match(shown.cell, /^第一行<br>\s*第二行$/, `cell: ${shown.cell}`);
    assert.deepEqual([shown.sub, shown.bold.includes('粗体'), shown.summary], ['2', true, 'HTML-SUMMARY']);
    assert.match(shown.text, /Vec<String>/);
    assert.doesNotMatch(shown.text, /<br>|<b>|<sub>|<details>/);

    step('a turn\'s work shows while it runs and while its answer streams, then folds under its overview');
    await send('FOLDWORK please');
    const work = assistant.filter({ hasText: 'FOLD-NARRATION-ONE' }).last();
    await work.locator('details.tool-block[data-tool-name="Read"]').first().waitFor({ timeout: 30000 });
    assert.equal(await work.locator('details.process-fold').count(), 0, 'no fold while the work runs');
    assert.match(await work.innerText(), /FOLD-NARRATION-ONE/);
    await page.screenshot({ path: path.join(output, 'fold-running.png') });
    // agy cannot tell the answer from more work while it streams (scripts/agy-matrix/probe-answer-start.mjs): all stays.
    await waitReply('FOLD-ANSWER-START', 30000);
    assert.equal(await work.locator('details.process-fold').count(), 0, 'no fold while the answer streams');
    assert.match(await work.innerText(), /FOLD-NARRATION-TWO/);
    // Read as it streams, scrolled up a little (no longer following the latest): the work folding above does not move it.
    const scroller = page.locator('.desk-pane[data-view="primary"] .conversation-scroll'), frame = await scroller.boundingBox();
    await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 3);
    await page.mouse.wheel(0, -90);
    const answerTop = () => page.evaluate(() => {
      const view = document.querySelector('.desk-pane[data-view="primary"] .conversation-scroll');
      const block = [...view.querySelectorAll('article.message-assistant:not([data-leaving]) .markdown p')]
        .find(element => element.textContent.includes('FOLD-ANSWER-START') && !element.closest('.process-fold'));
      return block ? block.getBoundingClientRect().top - view.getBoundingClientRect().top : null;
    });
    // What fades in from here on: the rest of the answer may, nothing already shown (and not the fold) when it folds.
    await work.evaluate(element => {
      window.foldFades = [];
      new MutationObserver(records => { for (const record of records) for (const node of record.type === 'attributes' ? [record.target] : record.addedNodes)
        if (node instanceof Element && (node.getAttribute('data-fade') === 'in' || node.hasAttribute('data-text-fade')))
          window.foldFades.push(`${node.className || node.localName}: ${node.textContent.slice(0, 60)}`); })
        .observe(element, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-fade'] });
    });
    await page.waitForTimeout(500);
    const reading = await answerTop();
    const fold = work.locator('details.process-fold');
    await fold.waitFor({ state: 'attached', timeout: 30000 });
    await page.waitForTimeout(400);
    const folded = await answerTop();
    assert.ok(reading !== null && folded !== null && Math.abs(folded - reading) <= 2, `the answer stays where it was read: ${reading} → ${folded}`);
    assert.equal(await fold.evaluate(element => element.open), false, 'folded once the answer is in');
    const fades = await page.evaluate(() => window.foldFades);
    assert.ok(!fades.some(fade => /FOLD-ANSWER-START|FOLD-NARRATION|process-fold/.test(fade)), `nothing shown before fades in again: ${fades.join(' | ')}`);
    const overview = await fold.locator(':scope > summary').innerText();
    console.log(`FOLD ${overview}`);
    // The two reads; keeping the step list along the way is no tool call.
    assert.match(overview, /^执行过程 · 用时 \d+秒 · 调用 2 次工具$/);
    assert.doesNotMatch(await work.innerText(), /FOLD-NARRATION/, 'the work is out of sight');
    assert.match(await work.innerText(), /FOLD-ANSWER-START[\s\S]*FOLD-ANSWER-END/);
    assert.match(await work.evaluate(element => element.textContent), /FOLD-NARRATION-ONE[\s\S]*FOLD-NARRATION-TWO/, 'still in the page');
    await page.screenshot({ path: path.join(output, 'fold-folded.png') });

    step('a click opens the fold below its row, another closes it');
    await page.locator('.scroll-latest').click();
    await page.locator('.scroll-latest').waitFor({ state: 'detached' });
    const row = fold.locator(':scope > summary'), rowTop = async () => (await row.boundingBox()).y;
    const top = await rowTop();
    // On its label: the row runs the width of the reply.
    await row.click({ position: { x: 24, y: 8 } });
    await page.waitForFunction(() => [...document.querySelectorAll('details.process-fold')].at(-1)?.open === true);
    await page.waitForTimeout(300);
    assert.match(await work.innerText(), /FOLD-NARRATION-ONE[\s\S]*FOLD-NARRATION-TWO[\s\S]*FOLD-ANSWER-START/);
    assert.ok(Math.abs(await rowTop() - top) <= 2, 'the row stays put as it opens');
    await page.screenshot({ path: path.join(output, 'fold-open.png') });
    await row.click({ position: { x: 24, y: 8 } });
    await page.waitForFunction(() => [...document.querySelectorAll('details.process-fold')].at(-1)?.open === false);
    await page.waitForTimeout(300);
    assert.ok(Math.abs(await rowTop() - top) <= 2, 'and as it closes');

    step('the search finds what a fold hides (narration is reply text) and opens it; the rail opens the turn with its answer');
    // Find is ⌘F on macOS (Ctrl+F there is left alone, conversation-search.ts commandKey).
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+F' : 'Control+F');
    const search = page.locator('.conversation-search');
    await search.waitFor();
    assert.equal(await search.getByRole('checkbox', { name: '只搜索正文' }).isChecked(), true);
    await search.getByRole('textbox', { name: '在对话中搜索' }).fill('FOLD-NARRATION-TWO');
    await page.waitForFunction(() => document.querySelector('.conversation-search-count')?.textContent === '1/1', null, { timeout: 10000 });
    await page.waitForFunction(() => [...document.querySelectorAll('details.process-fold')].at(-1)?.open === true, null, { timeout: 10000 });
    await page.keyboard.press('Escape');
    await search.waitFor({ state: 'detached' });
    let railCard;
    for (const dot of await rail().locator('.turn-dot').all()) {
      const box = await dot.boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(250);
      const card = rail().locator('.turn-card');
      await card.waitFor();
      if (await card.locator('.turn-card-prompt').textContent() === 'FOLDWORK please') { railCard = card; break; }
    }
    assert.ok(railCard, 'the turn on the rail');
    assert.equal(await railCard.locator('.turn-card-reply').textContent(), 'FOLD-ANSWER-START the notes say hello. Second line of the answer. FOLD-ANSWER-END');
    await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2);

    step('a turn whose only calls keep the step list folds nothing');
    await send('STEPSONLY please');
    await waitReply('STEPSONLY-ANSWER planned.', 30000);
    await page.waitForFunction(() => document.querySelector('.session-row.active')?.getAttribute('data-status') === 'idle', null, { timeout: 30000 });
    const planned = assistant.filter({ hasText: 'STEPSONLY-ANSWER' }).last();
    assert.equal(await planned.locator('details.process-fold').count(), 0);
    assert.match(await planned.innerText(), /STEPSONLY-NARRATION planning\.[\s\S]*STEPSONLY-ANSWER planned\./);

    step('two questions, the second typed in: a card with both answers');
    await send('ASKTWO now');
    const question = page.locator('section.permission-card:not([data-leaving])');
    await question.filter({ hasText: 'Which size?' }).waitFor({ timeout: 30000 });
    await question.locator('[data-permission-option="1"]').click();
    const shape = question.filter({ hasText: 'Which shape?' });
    await shape.waitFor({ timeout: 30000 });
    await shape.locator('[data-permission-option="3"]').click();
    await shape.locator('[data-permission-write-in] input').fill('A hexagon, please');
    await shape.locator('[data-permission-write-in] button[type="submit"]').click();
    await waitReply('Got both.');
    // The question was work before the answer: it folds with it, the overview says so; opened, the card is there.
    const asked = assistant.filter({ hasText: 'Got both.' }).last().locator('details.process-fold');
    await asked.waitFor({ timeout: 15000 });
    assert.match(await asked.locator(':scope > summary').innerText(), /^执行过程 · 用时 \d+秒 · 提问 1 次$/);
    await asked.locator(':scope > summary').click();
    const answered = page.locator('section.answered-question[data-question-state="completed"]').last();
    await answered.waitFor({ timeout: 15000 });
    const rows = await answered.locator('li').evaluateAll(items => items.map(item => ({ ask: item.querySelector('.answered-question-text')?.textContent,
      answers: [...item.querySelectorAll('.answered-question-answer')].map(answer => answer.textContent), written: !!item.querySelector('[data-written] .answered-question-written') })));
    assert.deepEqual(rows, [{ ask: 'Which size?', answers: ['Small'], written: false }, { ask: 'Which shape?', answers: ['自己填写A hexagon, please'], written: true }]);

    step('a question skipped from the card: the card says so');
    await send('SKIPQ now');
    const skip = page.locator('section.permission-card:not([data-leaving])').filter({ hasText: 'Skip me?' });
    await skip.waitFor({ timeout: 30000 });
    await skip.locator('[data-permission-cancel="Escape"]').click();
    await waitReply('After skip.');
    const skipped = page.locator('section.answered-question', { hasText: 'Skip me?' });
    await skipped.waitFor({ state: 'attached', timeout: 15000 });
    assert.equal(await skipped.locator('.answered-question-answer[data-unanswered]').textContent(), '已跳过');
    await answered.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(output, 'answers.png') });

    step('a stopped reply shows its time too');
    await send('HOLD please');
    await waitReply('Starting a slow reply', 15000);
    await page.locator('form.composer .interrupt-button').click();
    await page.waitForFunction(() => document.querySelector('.session-row.active')?.getAttribute('data-status') === 'idle', null, { timeout: 30000 });
    const stopped = assistant.filter({ hasText: 'Starting a slow reply' }).last().locator('.turn-timing');
    await stopped.waitFor({ timeout: 15000 });
    assert.match(await stopped.getAttribute('title'), /^中断于 .+\n从提问到中断共/);
  } catch (error) { await dump(error); throw error; }
  console.log(JSON.stringify({ ok: true, steps: ['rail of a long conversation', 'jump to an unloaded turn', 'rail past the compaction', 'timing', 'long reply whole', 'html',
    'work folds once answered', 'fold opens and closes in place', 'search opens a fold, rail shows the answer', 'step list alone folds nothing', 'answered questions', 'skipped question', 'stopped timing'] }));
} finally {
  await app?.close().catch(() => {});
  // agy writes its caches as it quits: wait for it before the sandbox goes.
  await stopAgyServer(privateServer);
  await gateway.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
