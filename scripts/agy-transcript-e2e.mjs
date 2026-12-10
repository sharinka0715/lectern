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
  await page.getByRole('tab', { name: 'Antigravity' }).click();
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
    await skipped.waitFor({ timeout: 15000 });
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
  console.log(JSON.stringify({ ok: true, steps: ['rail of a long conversation', 'jump to an unloaded turn', 'rail past the compaction', 'timing', 'long reply whole', 'html', 'answered questions', 'skipped question', 'stopped timing'] }));
} finally {
  await app?.close().catch(() => {});
  // agy writes its caches as it quits: wait for it before the sandbox goes.
  await stopAgyServer(privateServer);
  await gateway.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
