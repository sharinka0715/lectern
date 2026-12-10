// npm run build && node scripts/conversation-search-e2e.mjs [packaged-executable]
// Find in the conversation (Ctrl+F, ⌘F on macOS; ConversationSearch.tsx), offline in demo mode:
// a saved conversation of 60 turns whose first page leaves older ones unloaded. The query matches
// across text split by bold, in any case; each match shows in turn (a long code line scrolls
// sideways, a closed group of tool rows opens), the first one shown is the one in view or the
// nearest above; "body only" (on at first) leaves out the tool rows; "load earlier" adds the older matches, the current one staying; a selection
// seeds the query; Esc clears the highlights and gives the focus back. In the live demo chat the
// count follows a reply as it streams in, without taking the focus from the input box.
// Screenshots in test-results/conversation-search-*/.
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron, resizeWindow } from "./fixtures/electron.mjs";
import { refreshFolderUntil } from "./fixtures/sidebar-refresh.mjs";

const root = await realpath(await mkdtemp(path.join(tmpdir(), "tcs-")));
const privateServer = createPrivateTmux(root);
const output = path.resolve("test-results", "conversation-search-" + Date.now());
await mkdir(output, { recursive: true });
const env = { ...privateServer.env, LECTERN_LOCALE: "zh-CN", TMPDIR: root,
  LECTERN_USER_DATA: path.join(root, "profile"), CLAUDE_CONFIG_DIR: path.join(root, "claude"),
  LECTERN_NODE_BINARY: process.execPath, LECTERN_LOG_DIR: path.join(output, "diagnostics"), LECTERN_DIAGNOSTIC_CONTENT: "0" };
delete env.ELECTRON_RUN_AS_NODE; delete env.LECTERN_DEV_URL;
const primary = process.platform === "darwin" ? "Meta" : "Control";
let app, page;
const report = {};

/** The word searched for: in turn 3 (an older page), 40 (split by bold), 45 (the end of a long code
 * line, wrapped), 50 (two tool rows folded into a group, and their output, shown only when a row opens) and 58. */
const WORD = "灯塔";
const prompt = i => i === 3 ? `问题 3：${WORD}在哪里？` : i === 58 ? `问题 58：\n再说说那座${WORD}。` : `问题 ${i}`;
function reply(i) {
  if (i === 40) return `回复 40：海边有一座**灯**塔。Lighthouse 是它的英文名。`;
  if (i === 45) return "回复 45：\n\n```text\n" + "x".repeat(320) + ` ${WORD}在行尾\n` + "```";
  return `回复 ${i}：` + "这是一段普通的回复文字。".repeat(3 + (i % 3));
}

async function seedArchive(workspace) {
  const project = path.join(await app.evaluate(() => process.env.CLAUDE_CONFIG_DIR), "projects", workspace.cwd.replace(/[^a-z0-9-]/gi, "-"));
  const sessionId = randomUUID(), lines = [];
  let parentUuid = null;
  const add = (type, content, extra = {}) => {
    const uuid = randomUUID();
    lines.push(JSON.stringify({ type, uuid, parentUuid, sessionId, cwd: workspace.cwd, timestamp: new Date(1700000000000 + lines.length * 1000).toISOString(),
      message: { role: type, content, ...(type === "assistant" && { id: extra.id ?? uuid, stop_reason: extra.stop ?? "end_turn" }) } }));
    parentUuid = uuid;
  };
  for (let i = 0; i < 60; i++) {
    add("user", prompt(i));
    if (i === 50) for (const n of [1, 2]) {
      add("assistant", [{ type: "tool_use", id: `toolu_${n}`, name: "Bash", input: { command: `echo ${WORD} ${n}` } }], { id: "msg_tools", stop: "tool_use" });
      // The first one's output is long: its match is far down the output box, which scrolls by itself.
      const output = n === 1 ? Array.from({ length: 40 }, (_, line) => line === 35 ? `第 36 行：${WORD} ${n}` : `第 ${line + 1} 行`).join("\n") : `${WORD} ${n}`;
      add("user", [{ type: "tool_result", tool_use_id: `toolu_${n}`, content: output }]);
    }
    add("assistant", [{ type: "text", text: reply(i) }]);
  }
  await writeFile(path.join(project, sessionId + ".jsonl"), lines.join("\n") + "\n", { flag: "wx" });
  return sessionId;
}

const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 120)))));
const bar = () => page.locator(".conversation-search");
const box = () => bar().getByRole("textbox", { name: "在对话中搜索" });
const count = () => bar().locator(".conversation-search-count");
/** The painted matches: how many, the current one's text and where it is against the visible conversation. */
const painted = () => page.evaluate(() => {
  const all = CSS.highlights.get("lectern-search"), current = CSS.highlights.get("lectern-search-current");
  const range = current && [...current][0], viewport = document.querySelector(".conversation-scroll");
  const frame = viewport.getBoundingClientRect(), dock = document.querySelector(".composer-area").getBoundingClientRect();
  const searchBottom = document.querySelector(".conversation-search")?.getBoundingClientRect().bottom ?? frame.top;
  const rect = range?.getBoundingClientRect();
  // The box around it that scrolls by itself (an opened tool output), if any.
  let scroller;
  for (let element = range?.startContainer.parentElement; element && element !== viewport && !scroller; element = element.parentElement) {
    const style = getComputedStyle(element);
    if (!(element.scrollHeight > element.clientHeight + 1 && /auto|scroll/.test(style.overflowY))) continue;
    const frame = element.getBoundingClientRect();
    scroller = { scrollTop: element.scrollTop, inside: rect.top >= frame.top - 1 && rect.bottom <= frame.bottom + 1, output: !!element.closest(".tool-output") };
  }
  return { all: all?.size ?? 0, current: current?.size ?? 0, text: range?.toString(), turn: /[问回][题复] (\d+)/u.exec(range?.startContainer.parentElement?.closest(".message")?.textContent ?? "")?.[1],
    inView: !!rect && rect.height > 0 && rect.top >= Math.max(frame.top, searchBottom) - 1 && rect.bottom <= Math.min(frame.bottom, dock.top) + 1,
    scroller,
    group: range?.startContainer.parentElement?.closest("details.activity-group")?.open, following: !document.querySelector(".scroll-latest") };
});
async function expectCount(text, step) {
  await page.waitForFunction(([selector, want]) => document.querySelector(selector)?.textContent === want, [".conversation-search-count", text], { timeout: 10000 })
    .catch(async () => assert.fail(`${step}: the count reads ${JSON.stringify(text)}, not ${JSON.stringify(await count().textContent())}`));
  await settle();
  const state = await painted();
  report[step] = { count: text, ...state };
  return state;
}

try {
  const executable = process.argv[2];
  app = await _electron.launch({ args: executable ? ["--demo"] : [".", "--demo"], env, ...(executable && { executablePath: path.resolve(executable) }) });
  page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await resizeWindow(app, page, 1320, 840);
  const live = page.locator('.session-row.active[data-session-live="true"]');
  await live.waitFor();
  const liveId = await live.getAttribute("data-session-id");
  const [workspace] = await page.evaluate(() => window.desktop.listWorkspaces());
  const archiveId = await seedArchive(workspace);
  const row = id => page.locator(`.session-row[data-session-id="${id}"]`);
  await refreshFolderUntil(page, workspace.id, row(archiveId));
  await row(archiveId).click();
  await page.locator(".conversation-scroll").getByText("问题 59", { exact: true }).waitFor();
  await page.locator(".history-page-control").waitFor();
  const input = page.getByRole("textbox", { name: "发送给 Claude 的消息" });
  // A saved conversation's input box waits for "resume": the reader is in the conversation.
  const conversation = page.locator(".conversation-scroll");
  await conversation.focus();

  // 1. ⌘F / Ctrl+F opens the bar with the focus in it; older turns are not loaded, and it says so.
  await page.keyboard.press(`${primary}+F`);
  await box().waitFor();
  assert.equal(await box().evaluate(element => element === document.activeElement), true, "the search box takes the focus");
  await bar().getByText("只搜索了已加载的消息").waitFor();
  const anchor = await page.evaluate(() => {
    const card = document.querySelector(".activity-float-anchor")?.getBoundingClientRect();
    return card && { card: card.top, bar: document.querySelector(".conversation-search").getBoundingClientRect().bottom };
  });
  report.activityCard = anchor;
  if (anchor) assert.ok(anchor.card >= anchor.bar, "the activity card moves down below the bar");

  // 2. Typed: "body only" is on at first, so the prompts' and replies' matches only (turn 40 across its
  // bold, 45, 58), not the two folded tool rows'. The current one is the latest, in view at the bottom.
  const bodyOnly = bar().getByRole("checkbox", { name: "只搜索正文" });
  assert.equal(await bodyOnly.isChecked(), true, "body only by default");
  await box().fill(WORD);
  let state = await expectCount("3/3", "body only");
  assert.equal(state.all + state.current, 3, "the tool rows' matches are not painted");
  // (Its line is just under the bar, which has a row more for the option: it scrolls into view.)
  assert.ok(state.turn === "58" && state.inView, "the match in view is current: " + JSON.stringify(state));
  // Turned off: the tool rows join (but not their output, shown only when a row opens); the same match
  // stays current, and as it is in view nothing scrolls.
  const scrolled = () => conversation.evaluate(element => element.scrollTop);
  const top = await scrolled();
  await bodyOnly.uncheck();
  state = await expectCount("5/5", "typed");
  assert.equal(await scrolled(), top, "nothing scrolled");
  assert.equal(await box().evaluate(element => element === document.activeElement), true, "clicked, the option leaves the focus in the box");
  assert.equal(state.all + state.current, 5, "every loaded match is painted");
  assert.equal(state.current, 1, "one current match");
  assert.equal(state.turn, "58", "the match in view is current");
  // The highlight colours come from the theme tokens on :root (styles.css).
  report.colours = await page.evaluate(() => ["lectern-search", "lectern-search-current"].map(name =>
    getComputedStyle(document.querySelector(".message-content"), `::highlight(${name})`).backgroundColor));
  assert.deepEqual(report.colours, ["rgb(255, 227, 110)", "rgb(255, 154, 60)"]);
  assert.ok(state.inView, "in view");
  await page.screenshot({ path: path.join(output, "typed.png") });

  // 3. Back through them (Shift+Enter): each scrolls into view below the bar and above the input area.
  await page.keyboard.press("Shift+Enter");
  state = await expectCount("4/5", "second tool row");
  assert.equal(state.turn, "50");
  assert.ok(state.group === true && state.inView, "the closed group of tool rows opens to show it: " + JSON.stringify(state));
  assert.ok(!state.following, "the conversation stops following the latest message");
  await page.keyboard.press("Shift+Enter");
  state = await expectCount("3/5", "first tool row");
  assert.ok(state.turn === "50" && state.inView);
  await page.keyboard.press("Shift+Enter");
  state = await expectCount("2/5", "long code line");
  assert.ok(state.turn === "45" && state.inView, "the match at the end of the wrapped code line is in view");
  await page.screenshot({ path: path.join(output, "code-line.png") });
  await page.keyboard.press("Shift+Enter");
  state = await expectCount("1/5", "across bold");
  assert.ok(state.turn === "40" && state.inView && state.text === WORD, "the match spans the bold 灯 and the plain 塔");
  assert.equal(await page.evaluate(() => [...CSS.highlights.get("lectern-search-current")][0].startContainer.parentElement.localName), "strong");
  await page.keyboard.press("Shift+Enter");
  state = await expectCount("5/5", "round the start");
  assert.ok(state.turn === "58" && state.inView);
  await page.keyboard.press("Enter");
  state = await expectCount("1/5", "round the end");
  assert.equal(state.turn, "40");
  // The buttons and F3 do the same.
  await bar().getByRole("button", { name: "下一个", exact: true }).click();
  await expectCount("2/5", "next button");
  await page.keyboard.press("F3");
  await expectCount("3/5", "F3");
  await page.keyboard.press("Shift+F3");
  await expectCount("2/5", "Shift+F3");
  await bar().getByRole("button", { name: "上一个", exact: true }).click();
  state = await expectCount("1/5", "previous button");
  assert.equal(state.turn, "40");

  // 4. Earlier messages load (the bar's button): turn 3's match joins, turn 40's stays current.
  await bar().getByRole("button", { name: "加载更早的消息", exact: true }).click();
  state = await expectCount("2/6", "earlier loaded");
  assert.equal(state.turn, "40", "the same match stays current");
  await page.waitForFunction(() => !document.querySelector(".conversation-search-older"));
  await box().press("Shift+Enter");
  state = await expectCount("1/6", "older match");
  assert.ok(state.turn === "3" && state.inView);

  // 4b. A tool row opened by the reader: its command and output are searched too. The output's match is
  // far down its box, which scrolls by itself to show it.
  const toolRow = page.locator("details.activity-group details.tool-block").first();
  await toolRow.locator("summary").click();
  await toolRow.locator(".tool-output").waitFor();
  await page.waitForFunction(() => !/\/6$/u.test(document.querySelector(".conversation-search-count")?.textContent ?? ""));
  report.toolOpened = await count().textContent();
  for (let press = 0; press < 12 && !state.scroller?.output; press++) {
    await box().press("Enter");
    await settle();
    state = await painted();
  }
  report.toolOutput = state;
  assert.ok(state.scroller?.output, "a match in the opened tool's output: " + JSON.stringify(state));
  assert.ok(state.scroller.scrollTop > 0 && state.scroller.inside && state.inView, "its box scrolled down to the match: " + JSON.stringify(state.scroller));
  await page.screenshot({ path: path.join(output, "tool-output.png") });
  // "Body only" again, the tool open: neither its command nor its output, so turns 3, 40, 45 and 58;
  // the next one after the tool's output (turn 58's) becomes current. Off again for what follows.
  await bodyOnly.check();
  state = await expectCount("4/4", "body only, tool open");
  assert.ok(state.turn === "58" && !state.scroller, "the next match in the body: " + JSON.stringify(state));
  await page.screenshot({ path: path.join(output, "body-only.png") });
  await bodyOnly.uncheck();
  await page.waitForFunction(() => !/\/4$/u.test(document.querySelector(".conversation-search-count")?.textContent ?? ""));

  // 5. Another query from the latest message: none in view, so the nearest one above shows. Any case.
  await page.locator(".scroll-latest").click();
  await page.waitForFunction(() => !document.querySelector(".scroll-latest"));
  await box().fill("LIGHTHOUSE");
  state = await expectCount("1/1", "any case");
  assert.ok(state.turn === "40" && state.inView && state.text === "Lighthouse" && !state.following);
  // 6. Nothing found: said so, nothing painted, nothing to step through.
  await box().fill("没有这个词");
  state = await expectCount("无结果", "no result");
  assert.equal(state.all + state.current, 0);
  assert.equal(await bar().getByRole("button", { name: "下一个", exact: true }).isDisabled(), true);
  // 7. Text selected in the conversation (the reader clicked into it) becomes the query at the next ⌘F / Ctrl+F.
  await page.locator(".message-user .user-text", { hasText: "问题 57" }).evaluate(element => {
    element.closest(".conversation-scroll").focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(element);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await page.keyboard.press(`${primary}+F`);
  await page.waitForFunction(() => document.querySelector(".conversation-search input")?.value === "问题 57");
  state = await expectCount("1/1", "selection");
  assert.equal(state.turn, "57");
  assert.equal(await box().evaluate(element => element === document.activeElement && element.selectionStart === 0 && element.selectionEnd === element.value.length), true,
    "the box has the focus, its text selected");
  // 8. Esc: the bar and the highlights go, the focus goes back where it was (the conversation).
  await box().press("Escape");
  await bar().waitFor({ state: "detached" });
  assert.deepEqual(await page.evaluate(() => [CSS.highlights.has("lectern-search"), CSS.highlights.has("lectern-search-current")]), [false, false]);
  assert.equal(await conversation.evaluate(element => element === document.activeElement), true, "the focus is back in the conversation");
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector(".transcript-area")).getPropertyValue("--search-height")), "");

  // 9. (Turned off, "body only" stays off when the search opens again, in this pane or the other.)
  // The live chat: the count follows the prompt sent and the reply streaming in (held after its first
  // characters, then saved), and the focus stays in the input box all along.
  await row(liveId).click();
  await page.locator(".message-assistant").first().waitFor();
  await input.click();
  await page.keyboard.press(`${primary}+F`);
  assert.equal(await bodyOnly.isChecked(), false, "body only stays as the reader left it");
  await box().fill(WORD);
  await expectCount("无结果", "live, before");
  await input.fill(`${WORD} mock-hold`);
  await input.press("Enter");
  await page.locator('.message-assistant[data-source="preview"]').getByText(`已收到你的消息：${WORD}`).waitFor();
  state = await expectCount("1/2", "live, streaming");
  assert.equal(state.all + state.current, 2, "the prompt and the reply streaming in");
  assert.equal(await input.evaluate(element => element === document.activeElement), true, "the input box keeps the focus");
  await writeFile(path.join(await app.evaluate(() => process.env.CLAUDE_CONFIG_DIR), "mock-release"), "");
  await page.waitForFunction(word => {
    const last = [...document.querySelectorAll(".message-assistant")].at(-1);
    return last?.getAttribute("data-source") === "jsonl" && last.textContent.includes(`已收到你的消息：${word}`);
  }, WORD, { timeout: 30000 });
  await page.waitForTimeout(600);
  state = await expectCount("1/2", "live, saved");
  assert.equal(state.all + state.current, 2, "still two once the reply is saved");
  assert.equal(await input.evaluate(element => element === document.activeElement), true, "the input box still has the focus");
  await page.screenshot({ path: path.join(output, "live.png") });
  await page.keyboard.press(`${primary}+F`);
  await box().press("Escape");
  await bar().waitFor({ state: "detached" });

  // 10. Split view: ⌘F / Ctrl+F searches the pane in use; each pane keeps its own search, both painted,
  // and F3 steps only through the one of the pane in use.
  const side = view => ({ bar: page.locator(`.desk-pane[data-view="${view}"] .conversation-search`),
    count: page.locator(`.desk-pane[data-view="${view}"] .conversation-search-count`) });
  await row(archiveId).click({ button: "right" });
  await page.getByRole("menuitem", { name: "在旁边分屏打开" }).click();
  await page.locator('.desk-pane[data-view="secondary"]').getByText("问题 59", { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('.desk-pane[data-view="secondary"]')?.dataset.active === "true");
  await page.locator('.desk-pane[data-view="secondary"] .conversation-scroll').focus();
  await page.keyboard.press(`${primary}+F`);
  await side("secondary").bar.getByRole("textbox").fill(WORD);
  // Opened again from the cache: all its pages are loaded since step 4 (and it shows where it was read in the
  // other pane, so the match nearest to that place is the current one).
  await page.waitForFunction(() => /^\d\/6$/.test(document.querySelector('.desk-pane[data-view="secondary"] .conversation-search-count')?.textContent ?? ""));
  const secondaryCount = await side("secondary").count.textContent();
  assert.equal(await side("primary").bar.count(), 0, "only the pane in use searches");
  await page.locator('.desk-pane[data-view="primary"] .conversation-scroll').click({ position: { x: 20, y: 20 } });
  await page.waitForFunction(() => document.querySelector('.desk-pane[data-view="primary"]')?.dataset.active === "true");
  await page.keyboard.press(`${primary}+F`);
  await side("primary").bar.getByRole("textbox").fill(WORD);
  await page.waitForFunction(() => document.querySelector('.desk-pane[data-view="primary"] .conversation-search-count')?.textContent === "1/2");
  report.split = await page.evaluate(() => CSS.highlights.get("lectern-search").size + CSS.highlights.get("lectern-search-current").size);
  assert.equal(report.split, 8, "the six matches of one pane and the two of the other are all painted");
  await page.keyboard.press("F3");
  await page.waitForFunction(() => document.querySelector('.desk-pane[data-view="primary"] .conversation-search-count')?.textContent === "2/2");
  assert.equal(await side("secondary").count.textContent(), secondaryCount, "the other pane's search did not move");
  await page.screenshot({ path: path.join(output, "split.png") });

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
