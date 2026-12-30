// npm run build && node scripts/turn-rail-e2e.mjs [packaged-executable]
// The turn rail (TurnRail.tsx), offline in demo mode: a saved conversation of 60 turns (one prompt rewound,
// its abandoned branch still in the file) whose first page leaves most of them unloaded. The rail has a dot
// for every turn of the selected branch, the older ones from the target's turn index; hovering one shows the
// opening of its prompt and reply, its place and time; clicking a loaded turn brings its prompt to the top and
// stops following the latest reply; clicking an older one reads the history up to it first. The keys move along
// the rail and go to a turn. A short conversation has round dots. The rail goes back to the compaction above the
// oldest page read (a line at each compaction): one after turn 20 of 60, and 400 turns with three of them. Screenshots in test-results/turn-rail-*/.
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron, resizeWindow } from "./fixtures/electron.mjs";
import { refreshFolderUntil } from "./fixtures/sidebar-refresh.mjs";

const root = await realpath(await mkdtemp(path.join(tmpdir(), "ttr-")));
const privateServer = createPrivateTmux(root);
const output = path.resolve("test-results", "turn-rail-" + Date.now());
await mkdir(output, { recursive: true });
const env = { ...privateServer.env, LECTERN_LOCALE: "zh-CN", TMPDIR: root,
  LECTERN_USER_DATA: path.join(root, "profile"), CLAUDE_CONFIG_DIR: path.join(root, "claude"),
  LECTERN_NODE_BINARY: process.execPath, LECTERN_LOG_DIR: path.join(output, "diagnostics"), LECTERN_DIAGNOSTIC_CONTENT: "0" };
delete env.ELECTRON_RUN_AS_NODE; delete env.LECTERN_DEV_URL;
let app, page;
const report = {};
const TURNS = 60, START = 1700000000000;

/** 60 turns; before turn 30 an abandoned prompt on the same parent (a rewind), never on the rail. */
async function seedArchive(workspace, turns = TURNS) {
  const project = path.join(await app.evaluate(() => process.env.CLAUDE_CONFIG_DIR), "projects", workspace.cwd.replace(/[^a-z0-9-]/gi, "-"));
  const sessionId = randomUUID(), lines = [], turnIds = [];
  let parentUuid = null;
  const add = (type, content, parent = parentUuid) => {
    const uuid = randomUUID();
    lines.push(JSON.stringify({ type, uuid, parentUuid: parent, sessionId, cwd: workspace.cwd, timestamp: new Date(START + lines.length * 60_000).toISOString(),
      message: { role: type, content, ...(type === "assistant" && { id: uuid, stop_reason: "end_turn" }) } }));
    return uuid;
  };
  for (let i = 0; i < turns; i++) {
    if (i === 30) { const dropped = add("user", "被放弃的分支", parentUuid); add("assistant", [{ type: "text", text: "被放弃的回复" }], dropped); }
    const prompt = parentUuid = add("user", `问题 ${i}：` + "请看一下这一轮的内容。".repeat(i === 0 ? 6 : 1));
    parentUuid = add("assistant", [{ type: "text", text: `**回复 ${i}**：` + "这是一段普通的回复文字。".repeat(2 + (i % 3)) }]);
    turnIds.push({ prompt, reply: parentUuid });
  }
  const file = path.join(project, sessionId + ".jsonl");
  await writeFile(file, lines.join("\n") + "\n", { flag: "wx" });
  return { sessionId, file, turnIds };
}

/** `turns` short turns; a compaction (boundary, summary) after each turn in `compactAfter`; `longTail`: the last
 * turns each carry a long tool output, so the first page holds the last turn only (the rail appears once the older
 * turns come from the index, after its first render); `replyBytes`: each reply that long (pages hold fewer turns). */
async function seedShaped(workspace, { turns, compactAfter = [], longTail = 0, replyBytes = 0 }) {
  const project = path.join(await app.evaluate(() => process.env.CLAUDE_CONFIG_DIR), "projects", workspace.cwd.replace(/[^a-z0-9-]/gi, "-"));
  const sessionId = randomUUID(), lines = [];
  let parentUuid = null;
  const push = record => { lines.push(JSON.stringify({ sessionId, cwd: workspace.cwd, timestamp: new Date(START + lines.length * 60_000).toISOString(), ...record })); return record.uuid; };
  const add = (type, content, stop = "end_turn") => parentUuid = push({ type, uuid: randomUUID(), parentUuid,
    message: { role: type, content, ...(type === "assistant" && { id: randomUUID(), stop_reason: stop }) } });
  for (let i = 0; i < turns; i++) {
    add("user", `问题 ${i}：请看一下这一轮的内容。`);
    if (i >= turns - longTail) {
      const tool = randomUUID();
      add("assistant", [{ type: "tool_use", id: tool, name: "Bash", input: { command: "cat big.log" } }], "tool_use");
      add("user", [{ type: "tool_result", tool_use_id: tool, content: "日志行\n".repeat(60_000) }]);
    }
    add("assistant", [{ type: "text", text: `回复 ${i}：这是一段普通的回复文字。` + "很长的内容。".repeat(Math.ceil(replyBytes / 18)) }]);
    if (compactAfter.includes(i)) {
      const boundary = push({ type: "system", subtype: "compact_boundary", uuid: randomUUID(), parentUuid: null, logicalParentUuid: parentUuid, compactMetadata: { trigger: "manual" } });
      parentUuid = push({ type: "user", uuid: randomUUID(), parentUuid: boundary, isCompactSummary: true, isVisibleInTranscriptOnly: true,
        message: { role: "user", content: "之前对话的摘要" } });
    }
  }
  await writeFile(path.join(project, sessionId + ".jsonl"), lines.join("\n") + "\n", { flag: "wx" });
  return sessionId;
}
/** Open a seeded conversation from the sidebar. */
async function open(workspace, sessionId) {
  const row = page.locator(`.session-row[data-session-id="${sessionId}"]`);
  await refreshFolderUntil(page, workspace.id, row);
  await row.click();
}

const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 120)))));
const rail = () => page.locator('.desk-pane[data-view="primary"] .turn-rail');
const dot = index => rail().locator(".turn-dot").nth(index);
const card = () => rail().locator(".turn-card");
/** Hover the dot of turn `index` (the rail picks the nearest one to the pointer). */
async function hover(index) {
  const box = await dot(index).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await card().waitFor();
  return card().evaluate(element => ({
    prompt: element.querySelector(".turn-card-prompt")?.textContent, reply: element.querySelector(".turn-card-reply")?.textContent ?? null,
    note: element.querySelector(".turn-card-note")?.textContent ?? null, foot: element.querySelector(".turn-card-foot")?.textContent }));
}
/** The rail: its turns, those not loaded, each compaction's line as the number of turns above it, whether each
 * line is between those two turns (in the gap of its own), and whether the turns are ticks. */
const railShape = () => rail().evaluate(element => {
  const top = item => parseFloat(item.style.top);
  const dots = [...element.querySelectorAll(".turn-dot")].map(top);
  const lines = [...element.querySelectorAll(".turn-compact:not(.hovered)")].map(top).sort((a, b) => a - b);
  const before = lines.map(at => dots.filter(dot => dot < at).length);
  return { turns: dots.length, unloaded: element.querySelectorAll(".turn-dot.unloaded").length, lines: before,
    between: lines.map((at, k) => (before[k] === 0 || dots[before[k] - 1] < at - 1) && (before[k] === dots.length || dots[before[k]] > at + 1)),
    ticks: !!element.querySelector(".turn-rail-track.ticks") };
});
/** Hover the line of the `index`th compaction: its card. */
async function hoverLine(index) {
  const box = await rail().locator(".turn-compact:not(.hovered)").nth(index).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await rail().locator(".turn-card-compact").waitFor();
  return rail().locator(".turn-card-compact").evaluate(element => ({ prompt: element.querySelector(".turn-card-prompt")?.textContent,
    detail: element.querySelector(".turn-card-reply")?.textContent, foot: element.querySelector(".turn-card-foot")?.textContent ?? null }));
}
/** Read one page of older history with the button above the messages. */
async function loadEarlier() {
  await page.locator(".history-page-control button").click();
  await page.waitForFunction(() => document.querySelector(".history-page-control")?.getAttribute("aria-busy") !== "true");
  await settle();
}
/** The prompt `text` against the top of the visible conversation (px), or null when it is not there. */
const promptTop = text => page.evaluate(wanted => {
  const viewport = document.querySelector('.desk-pane[data-view="primary"] .conversation-scroll');
  const message = [...viewport.querySelectorAll('article.message-user')].find(element => element.textContent.includes(wanted));
  return message ? Math.round(message.getBoundingClientRect().top - viewport.getBoundingClientRect().top) : null;
}, text);

try {
  const executable = process.argv[2];
  app = await _electron.launch({ args: executable ? ["--demo"] : [".", "--demo"], env, ...(executable && { executablePath: path.resolve(executable) }) });
  page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await resizeWindow(app, page, 1320, 840);
  await page.locator('.session-row.active[data-session-live="true"]').waitFor();
  const [workspace] = await page.evaluate(() => window.desktop.listWorkspaces());
  const { sessionId: archiveId } = await seedArchive(workspace);
  const row = page.locator(`.session-row[data-session-id="${archiveId}"]`);
  await refreshFolderUntil(page, workspace.id, row);
  await row.click();
  await page.locator(".conversation-scroll").getByText(`问题 ${TURNS - 1}：`).waitFor();
  await page.locator(".history-page-control").waitFor();
  report.loadedTurns = await page.locator('.desk-pane[data-view="primary"] article.message-user').count();
  assert.ok(report.loadedTurns < TURNS, "the first page leaves older turns unloaded");

  // Every turn of the selected branch has a dot, the older ones from the index.
  await page.waitForFunction(total => document.querySelector('.desk-pane[data-view="primary"] .turn-rail')?.dataset.turns === String(total), TURNS);
  report.unloadedDots = await rail().locator(".turn-dot.unloaded").count();
  assert.equal(report.unloadedDots, TURNS - report.loadedTurns);
  const center = await rail().evaluate(element => {
    const track = element.querySelector(".turn-rail-track").getBoundingClientRect(), area = element.getBoundingClientRect();
    return { trackMiddle: Math.round(track.top + track.height / 2), railMiddle: Math.round(area.top + area.height / 2), left: Math.round(track.left) };
  });
  assert.ok(Math.abs(center.trackMiddle - center.railMiddle) <= 2, `centered beside the conversation: ${JSON.stringify(center)}`);

  // Sidebar collapse & expand handle never overlaps the turn rail.
  const handleRailGap = () => page.evaluate(() => {
    const handle = document.querySelector(".nav-handle")?.getBoundingClientRect();
    const track = document.querySelector('.desk-pane[data-view="primary"] .turn-rail-track')?.getBoundingClientRect();
    return handle && track ? { handleRight: Math.round(handle.right), trackLeft: Math.round(track.left), gap: Math.round(track.left - handle.right) } : null;
  });
  const expandedGap = await handleRailGap();
  assert.ok(expandedGap && expandedGap.gap >= 4, `expanded nav-handle clear of turn-rail: ${JSON.stringify(expandedGap)}`);
  await page.locator(".nav-handle").click();
  await page.locator(".nav-handle.nav-handle-collapsed").waitFor();
  const collapsedGap = await handleRailGap();
  assert.ok(collapsedGap && collapsedGap.gap >= 4, `collapsed nav-handle clear of turn-rail: ${JSON.stringify(collapsedGap)}`);
  await page.screenshot({ path: path.join(output, "collapsed-rail-clear.png") });
  await page.locator(".nav-handle.nav-handle-collapsed").click();
  await page.locator("#workspace-sidebar").waitFor({ state: "visible" });

  // An older turn: its openings from the index, not loaded yet.
  const first = await hover(0);
  report.first = first;
  assert.match(first.prompt, /^问题 0：请看一下这一轮的内容。/);
  assert.match(first.reply, /^回复 0：这是一段普通的回复文字。/, "Markdown marks dropped");
  assert.equal(first.note, "还没加载，点击后读到这一轮");
  assert.match(first.foot, /^1 \/ 60\d{4}\/\d{1,2}\/\d{1,2} \d{1,2}:\d{2}$/);
  await page.screenshot({ path: path.join(output, "hover-older.png") });
  const abandoned = [];
  for (const index of [29, 30, 31]) abandoned.push((await hover(index)).prompt);
  assert.deepEqual(abandoned.map(text => text.split("：")[0]), ["问题 29", "问题 30", "问题 31"], "not the abandoned branch");
  const last = await hover(TURNS - 1);
  assert.equal(last.note, null, "a loaded turn");
  assert.match(last.foot, /^60 \/ 60/);
  await page.screenshot({ path: path.join(output, "hover-latest.png") });
  // The wheel over the rail scrolls the conversation under it.
  const scrollTop = () => page.evaluate(() => document.querySelector('.desk-pane[data-view="primary"] .conversation-scroll').scrollTop);
  const beforeWheel = await scrollTop();
  await page.mouse.wheel(0, -300);
  await page.waitForFunction(before => document.querySelector('.desk-pane[data-view="primary"] .conversation-scroll').scrollTop <= before - 250, beforeWheel);

  // A loaded turn: its prompt to the top; the conversation no longer follows the latest reply.
  const loadedIndex = TURNS - 5;
  await dot(loadedIndex).click();
  await settle();
  report.loadedTop = await promptTop(`问题 ${loadedIndex}：`);
  assert.ok(report.loadedTop !== null && report.loadedTop >= 0 && report.loadedTop <= 60, `prompt brought to the top: ${report.loadedTop}`);
  // Whole, below the band where the conversation fades out under the breadcrumbs.
  report.fadeBand = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.desk-pane[data-view="primary"] .transcript-area'), '::before').height));
  assert.ok(report.fadeBand > 0 && report.loadedTop >= report.fadeBand, `the prompt is below the top fade (${report.fadeBand}px): ${report.loadedTop}`);
  await page.locator(".scroll-latest").waitFor();
  await page.waitForFunction(index => document.querySelectorAll('.desk-pane[data-view="primary"] .turn-dot')[index]?.classList.contains("current"), loadedIndex);

  // The first turn: the history is read up to it, then it comes into view.
  await page.mouse.move(10, 10);
  await dot(0).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.desk-pane[data-view="primary"] article.message-user')].some(element => element.textContent.includes("问题 0：")));
  await settle();
  report.firstTop = await promptTop("问题 0：");
  assert.ok(report.firstTop !== null && report.firstTop >= report.fadeBand && report.firstTop <= 60, `the first prompt in view, below the top fade: ${report.firstTop}`);
  assert.equal(await rail().getAttribute("data-turns"), String(TURNS), "the same 60 turns, all loaded now");
  assert.equal(await rail().locator(".turn-dot.unloaded").count(), 0);
  assert.equal(await page.locator(".conversation-scroll").getByText("被放弃的分支").count(), 0);
  await page.screenshot({ path: path.join(output, "jumped-first.png") });

  // Keys: along the rail from where the reader is, and Enter goes there.
  const reading = await rail().evaluate(element => [...element.querySelectorAll(".turn-dot")].findIndex(item => item.classList.contains("current")));
  assert.ok(reading >= 0 && reading <= 2, `the reader is at the first turns: ${reading}`);
  await rail().locator(".turn-rail-track").focus();
  await page.keyboard.press("ArrowDown");
  assert.match((await card().locator(".turn-card-prompt").textContent()) ?? "", new RegExp(`^问题 ${reading + 1}：`));
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await settle();
  // The last one cannot reach the top: the conversation ends below it, scrolled to the bottom.
  report.endTop = await promptTop(`问题 ${TURNS - 1}：`);
  const bottom = await page.evaluate(() => { const viewport = document.querySelector('.desk-pane[data-view="primary"] .conversation-scroll');
    return { gap: Math.round(viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight), height: viewport.clientHeight }; });
  assert.ok(report.endTop !== null && report.endTop >= 0 && report.endTop < bottom.height && bottom.gap <= 4, `the last prompt in view at the bottom: ${report.endTop} ${JSON.stringify(bottom)}`);
  await page.waitForFunction(index => document.querySelectorAll('.desk-pane[data-view="primary"] .turn-dot')[index]?.classList.contains("current"), TURNS - 1);

  // A short conversation: round dots, all loaded, the latest one where the reader is.
  const short = await seedArchive(workspace, 9), shortId = short.sessionId;
  const shortRow = page.locator(`.session-row[data-session-id="${shortId}"]`);
  await refreshFolderUntil(page, workspace.id, shortRow);
  await shortRow.click();
  await page.waitForFunction(() => document.querySelector('.desk-pane[data-view="primary"] .turn-rail')?.dataset.turns === "9");
  assert.equal(await rail().locator(".turn-rail-track.ticks").count(), 0, "dots, not ticks");
  assert.equal(await rail().locator(".turn-dot.unloaded").count(), 0);
  await page.waitForFunction(() => document.querySelectorAll('.desk-pane[data-view="primary"] .turn-dot')[8]?.classList.contains("current"));
  report.shortFirst = await hover(0);
  assert.match(report.shortFirst.foot, /^1 \/ 9/);
  assert.equal(report.shortFirst.note, null);
  await page.screenshot({ path: path.join(output, "dots.png") });
  // A rewind in the terminal cuts the last two turns off while the reader is at the latest: fewer dots, no error.
  await page.mouse.move(10, 10);
  await appendFile(short.file, JSON.stringify({ type: "last-prompt", leafUuid: short.turnIds[6].reply, explicit: true, rewound: true,
    cutUuid: short.turnIds[7].prompt, sessionId: shortId, timestamp: new Date().toISOString() }) + "\n");
  await page.waitForFunction(() => document.querySelector('.desk-pane[data-view="primary"] .turn-rail')?.dataset.turns === "7");
  await page.waitForFunction(() => document.querySelectorAll('.desk-pane[data-view="primary"] .turn-dot')[6]?.classList.contains("current"));

  // A first page with only the last (long) turn: the rail shows up later, once the index came, and is still
  // measured: its dots spread down its height (it stayed 0 px tall, every dot at its top).
  await open(workspace, await seedShaped(workspace, { turns: 40, longTail: 3 }));
  await page.locator(".conversation-scroll").getByText("问题 39：").waitFor();
  report.longTailLoaded = await page.locator('.desk-pane[data-view="primary"] article.message-user').count();
  assert.equal(report.longTailLoaded, 1, "the first page holds the last turn only");
  await page.waitForFunction(() => document.querySelector('.desk-pane[data-view="primary"] .turn-rail')?.dataset.turns === "40");
  await settle();
  report.longTailRail = await rail().evaluate(element => {
    const dots = [...element.querySelectorAll(".turn-dot")].map(dot => dot.getBoundingClientRect());
    return { track: Math.round(element.querySelector(".turn-rail-track").getBoundingClientRect().height), spread: Math.round(dots.at(-1).top - dots[0].top) };
  });
  assert.ok(report.longTailRail.track > 200 && report.longTailRail.spread > 200, `measured once it appears: ${JSON.stringify(report.longTailRail)}`);
  assert.match((await hover(0)).prompt, /^问题 0：/);
  await page.screenshot({ path: path.join(output, "late-rail.png") });

  // A compaction after turn 20: at first the rail goes back to it (a line above the turns after it, from the
  // index); the pages read past it bring the turns before it, the line now between turns 20 and 21.
  await page.mouse.move(10, 10);
  await open(workspace, await seedShaped(workspace, { turns: 60, compactAfter: [19] }));
  await page.locator(".conversation-scroll").getByText("问题 59：").waitFor();
  await page.waitForFunction(() => document.querySelector('.desk-pane[data-view="primary"] .turn-rail')?.dataset.turns === "40");
  assert.ok(await rail().locator(".turn-dot.unloaded").count() > 0, "the older ones since the compaction from the index");
  assert.deepEqual((await railShape()).lines, [0], "a line above the first turn: there is more before it");
  report.compactedFirst = await hover(0);
  assert.match(report.compactedFirst.prompt, /^问题 20：/);
  assert.match(report.compactedFirst.foot, /^1 \/ 40/);
  report.compactionCard = await hoverLine(0);
  assert.equal(report.compactionCard.prompt, "对话在这里压缩过");
  await page.screenshot({ path: path.join(output, "compaction-line.png") });
  await page.mouse.move(10, 10);
  for (let i = 0; i < 20 && await page.locator(".history-page-control").count(); i++) await loadEarlier();
  await page.locator(".conversation-scroll").getByText("问题 0：").waitFor();
  assert.equal(await page.locator(".history-page-control").count(), 0, "the whole history is loaded");
  await page.waitForFunction(() => document.querySelector('.desk-pane[data-view="primary"] .turn-rail')?.dataset.turns === "60");
  const whole = await railShape();
  assert.deepEqual([whole.turns, whole.unloaded, whole.lines, whole.between], [60, 0, [20], [true]], "all of it, the line between turns 20 and 21");
  assert.match((await hover(0)).prompt, /^问题 0：/);

  // Hundreds of turns, three compactions: each page read up past a compaction extends the rail to the one before
  // (or the start); a line at each compaction, in its own gap between the ticks.
  await page.mouse.move(10, 10);
  const LONG = 400, cuts = [99, 199, 299];
  await open(workspace, await seedShaped(workspace, { turns: LONG, compactAfter: cuts, replyBytes: 20000 }));
  await page.locator(".conversation-scroll").getByText(`问题 ${LONG - 1}：`).waitFor();
  report.long = [];
  for (let round = 0; round < 12; round++) {
    // The oldest prompt loaded: the rail goes back to the start of its stretch between compactions.
    const oldest = await page.evaluate(() => Math.min(...[...document.querySelectorAll('.desk-pane[data-view="primary"] article.message-user')]
      .map(element => Number(/问题 (\d+)：/u.exec(element.textContent)?.[1])).filter(Number.isFinite)));
    const from = [0, ...cuts.map(cut => cut + 1)].filter(start => start <= oldest).at(-1);
    const lines = cuts.map(cut => cut + 1 - from).filter(at => at > 0);
    await page.waitForFunction(total => document.querySelector('.desk-pane[data-view="primary"] .turn-rail')?.dataset.turns === String(total), LONG - from)
      .catch(async error => { report.long.push({ oldest, from, shape: await railShape() }); throw error; });
    const shape = await railShape();
    report.long.push({ oldest, from, turns: shape.turns, lines: shape.lines });
    assert.deepEqual(shape.lines, from > 0 ? [0, ...lines] : lines, `lines at the compactions: ${JSON.stringify(report.long.at(-1))}`);
    assert.ok(shape.between.every(Boolean), "each line between its two turns");
    assert.equal(shape.ticks, LONG - from > 40, "ticks once there are many");
    if (round === 0) await page.screenshot({ path: path.join(output, "long-first.png") });
    if (!from) break;
    await loadEarlier();
  }
  assert.equal(report.long.at(-1).from, 0, "read back to the start: " + JSON.stringify(report.long));
  assert.ok(report.long.length >= 3, "in several steps: " + JSON.stringify(report.long));
  await page.screenshot({ path: path.join(output, "long-all.png") });
  report.longLast = await hover(LONG - 1);
  assert.match(report.longLast.foot, new RegExp(`^${LONG} \\/ ${LONG}`));

  // A subpixel rail has many more turns than screen pixels. Hit testing
  // and keyboard navigation must keep the exact index behind each band.
  await page.mouse.move(10, 10);
  await open(workspace, await seedShaped(workspace, { turns: 1500 }));
  await page.locator('.conversation-scroll').getByText('问题 1499：').waitFor();
  await page.waitForFunction(() => document.querySelector('.turn-rail')?.dataset.turns === '1500');
  await settle();
  const dense = rail().locator('.turn-rail-track');
  assert.equal(await dense.locator('.turn-band').count(), 2);
  assert.equal(await dense.locator('.turn-band.unloaded').count(), 1);
  assert.equal(await dense.getAttribute('aria-valuemax'), '1500');
  await dense.focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  assert.equal(await dense.getAttribute('aria-valuenow'), '2');
  assert.match(await card().locator('.turn-card-prompt').textContent(), /^问题 1：/);
  await page.keyboard.press('Enter');
  await page.locator('.conversation-scroll').getByText('问题 1：').waitFor();
  await settle();
  const secondTop = await promptTop('问题 1：');
  assert.ok(secondTop !== null && secondTop >= 0 && secondTop < 64);
  assert.equal(await dense.locator('.turn-band.unloaded').count(), 0);
  const box = await dense.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 2);
  await settle();
  assert.equal(await dense.getAttribute('aria-valuenow'), '1500');
  const finalTop = await promptTop('问题 1499：');
  assert.ok(finalTop !== null && finalTop > 0 && finalTop < 840);
  await page.screenshot({ path: path.join(output, 'dense-rail.png') });

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ success: true, report, output }));
} catch (error) {
  console.error(JSON.stringify({ report }));
  await page?.screenshot({ path: path.join(output, "failure.png") }).catch(() => {});
  throw error;
} finally {
  await app?.close();
  privateServer.killAll();
  await rm(root, { recursive: true, force: true });
}
