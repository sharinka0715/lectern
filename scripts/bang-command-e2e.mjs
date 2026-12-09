// npm run build && node scripts/bang-command-e2e.mjs [packaged-executable]
// A `!` command sent from the chat (Claude Code's bash mode, src/shared/shell-command.ts), offline in demo mode
// with the mock CLI (scripts/mock-claude.mjs runs it with sh and writes Claude Code's records): the bubble is the
// command in a monospace line coloured as shell; its reply is what it printed (colours kept, stderr apart, a long
// output folded), headed "命令输出", ended with a time and never "正在等待 Claude…"; one bubble only, claimed by its
// record; a prompt after it pairs with its own answer; one the model answers keeps its output above the answer.
// Running, it says so; stopped, Claude Code puts it back into its box in bash mode and Lectern into its own box,
// from which it is sent changed. Search finds the command and what it printed; copy gives what it printed.
// Screenshots in test-results/bang-command-*/.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron, resizeWindow } from "./fixtures/electron.mjs";
import { createPrivateTmux } from "./fixtures/private-tmux.mjs";

const root = await realpath(await mkdtemp(path.join(tmpdir(), "tbang-")));
const privateServer = createPrivateTmux(root);
const output = path.resolve("test-results", "bang-command-" + Date.now());
await mkdir(output, { recursive: true });
const env = { ...privateServer.env, LECTERN_LOCALE: "zh-CN", TMPDIR: root, LECTERN_USER_DATA: path.join(root, "profile"),
  LECTERN_NODE_BINARY: process.execPath, LECTERN_LOG_DIR: path.join(output, "diagnostics"), LECTERN_DIAGNOSTIC_CONTENT: "0" };
delete env.ELECTRON_RUN_AS_NODE; delete env.LECTERN_DEV_URL;
const primary = process.platform === "darwin" ? "Meta" : "Control";
let app, page;
const report = {};

const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 120)))));
const idle = () => page.waitForFunction(() => document.querySelector(".session-row.active")?.dataset.status === "idle"
  && !document.querySelector("textarea")?.matches(':disabled, [aria-disabled="true"]'), undefined, { timeout: 30000 });
/** The messages shown, oldest first: role, where they come from, their state and text. */
const messages = () => page.locator(".conversation-scroll .message:not([data-leaving])").evaluateAll(nodes => nodes.map(node => ({
  role: node.dataset.role, source: node.dataset.source, text: node.querySelector(".message-content")?.innerText ?? "",
  heading: node.querySelector(".message-heading strong")?.textContent, shell: node.querySelector(".shell-output")?.dataset.shellState,
  prompt: node.querySelector(".shell-prompt-code")?.textContent, waiting: !!node.querySelector("[data-fade-placeholder]"),
  timing: !!node.querySelector(".turn-timing"), interrupted: !!node.querySelector(".message-interrupted") })));
/** The bubble of a `!` command and the reply after it. */
async function turnOf(command) {
  const list = await messages(), at = list.findLastIndex(m => m.role === "user" && m.prompt === command);
  return at < 0 ? undefined : { prompt: list[at], reply: list[at + 1], count: list.filter(m => m.role === "user" && m.prompt === command).length };
}
async function send(text) {
  await idle();
  await input().fill(text);
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
}
const input = () => page.getByRole("textbox", { name: "发送给 Claude 的消息" });

try {
  const executable = process.argv[2];
  app = await _electron.launch({ args: executable ? ["--demo"] : [".", "--demo"], env, ...(executable && { executablePath: path.resolve(executable) }) });
  page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await resizeWindow(app, page, 1240, 900);
  await page.locator('.session-row.active[data-session-live="true"]').waitFor();
  await page.locator(".message-assistant").first().waitFor();

  // 1. The command's bubble, then what it printed as the reply, coloured (stdout and stderr together, as Claude
  // Code records a command that succeeded), finished.
  const coloured = "printf '\\033[32mgreen\\033[0m line\\n'; echo to-stderr >&2";
  await send("!" + coloured);
  await page.waitForFunction(() => document.querySelectorAll('.shell-output[data-shell-state="done"]').length === 1, undefined, { timeout: 30000 });
  await idle();
  await settle();
  let turn = await turnOf(coloured);
  report.coloured = turn;
  assert.equal(turn?.count, 1, "one bubble: the record claimed the one sent");
  assert.deepEqual([turn.prompt.source, turn.reply.role, turn.reply.heading, turn.reply.shell, turn.reply.waiting, turn.reply.timing],
    ["jsonl", "assistant", "命令输出", "done", false, true]);
  assert.equal(await page.locator('.message[data-source="pending"]').count(), 0);
  assert.equal(await page.getByText("正在等待 Claude…").count(), 0, "never waiting for Claude");
  const look = await page.locator(".shell-prompt").last().evaluate(node => ({
    font: getComputedStyle(node.querySelector(".shell-prompt-code")).fontFamily, mark: node.querySelector(".shell-prompt-mark")?.textContent,
    commands: [...node.querySelectorAll(".sh-command")].map(span => span.textContent), strings: [...node.querySelectorAll(".sh-string")].length }));
  report.look = look;
  assert.match(look.font, /mono/i, "a monospace line");
  assert.deepEqual([look.mark, look.commands], ["!", ["printf", "echo"]], "coloured as a shell command");
  assert.ok(look.strings > 0);
  const streams = await page.locator(".shell-output").last().evaluate(node => [...node.querySelectorAll(".shell-stream")].map(stream => ({
    kind: stream.dataset.stream, text: stream.querySelector(".shell-output-text").textContent, label: stream.querySelector(".shell-stream-label")?.textContent,
    green: [...stream.querySelectorAll(".tone-green")].map(span => span.textContent) })));
  assert.deepEqual(streams, [{ kind: "stdout", text: "green line\nto-stderr", label: undefined, green: ["green"] }]);
  // Copied, the reply is what the command printed.
  await page.locator(".message-assistant").filter({ has: page.locator(".shell-output") }).last().hover();
  await page.locator(".message-assistant").filter({ has: page.locator(".shell-output") }).last().getByRole("button", { name: "复制回复" }).click();
  assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), "green line\nto-stderr");
  // One that fails: what it printed is its error output (Claude Code records it under stderr), shown apart.
  await send("!echo failed-out; exit 3");
  await page.waitForFunction(() => document.querySelectorAll('.shell-output[data-shell-state="done"]').length === 2, undefined, { timeout: 30000 });
  const failed = await page.locator(".shell-output").last().evaluate(node => [...node.querySelectorAll(".shell-stream")].map(stream => ({
    kind: stream.dataset.stream, text: stream.querySelector(".shell-output-text").textContent, label: stream.querySelector(".shell-stream-label")?.textContent })));
  assert.deepEqual(failed, [{ kind: "stderr", text: "failed-out", label: "错误输出" }]);
  await page.screenshot({ path: path.join(output, "output.png") });

  // 2. A prompt after it pairs with its own answer.
  await send("命令之后的提问");
  await page.locator('.message-assistant[data-source="jsonl"]').getByText("已收到你的消息：命令之后的提问", { exact: true }).waitFor({ timeout: 30000 });
  await idle();
  const tail = (await messages()).slice(-4);
  assert.deepEqual(tail.map(m => [m.role, m.shell]), [["user", undefined], ["assistant", "done"], ["user", undefined], ["assistant", undefined]]);
  assert.match(tail[2].text, /^命令之后的提问$/u);
  assert.match(tail[3].text, /^已收到你的消息：命令之后的提问/u);

  // 3. A long output folds: it scrolls in a box of some lines until opened.
  await send("!seq 1 200");
  await page.waitForFunction(() => [...document.querySelectorAll('.shell-output[data-shell-state="done"]')].at(-1)?.textContent.includes("200"), undefined, { timeout: 30000 });
  const long = page.locator(".shell-output").last();
  const folded = await long.locator(".shell-output-text").evaluate(node => ({ folded: node.dataset.folded, scrolls: node.scrollHeight > node.clientHeight + 20 }));
  assert.deepEqual(folded, { folded: "true", scrolls: true });
  await long.getByRole("button", { name: "展开全部 200 行" }).click();
  const opened = await long.locator(".shell-output-text").evaluate(node => ({ folded: node.dataset.folded, scrolls: node.scrollHeight > node.clientHeight + 1 }));
  assert.deepEqual(opened, { folded: undefined, scrolls: false });
  await long.getByRole("button", { name: "收起输出" }).click();
  await idle();

  // 4. One the model answers (as in the cc-matrix sandbox): its output, then the answer, in one reply.
  await send("!echo mock-bang-reply");
  await page.locator(".message-assistant").last().getByText("看到了这条命令的输出。").waitFor({ timeout: 30000 });
  await idle();
  turn = await turnOf("echo mock-bang-reply");
  assert.deepEqual([turn.count, turn.reply.heading, turn.reply.shell], [1, "Claude", "done"]);
  assert.match(turn.reply.text, /^mock-bang-reply\n+看到了这条命令的输出。/u, "what it printed, then the answer: " + JSON.stringify(turn.reply.text));

  // 5. Running, it says so; stopped, Claude Code puts it back into its box (in bash mode) and Lectern into its
  // own; sent again changed, it runs (Lectern leaves bash mode in Claude Code's box first).
  await send("!echo held mock-hold");
  await page.locator('.shell-output[data-shell-state="running"]').getByText("命令运行中…").waitFor();
  await page.waitForFunction(() => document.querySelector(".session-row.active")?.dataset.status === "working");
  turn = await turnOf("echo held mock-hold");
  assert.deepEqual([turn.prompt.source, turn.reply.shell, turn.reply.waiting], ["pending", "running", false]);
  await page.screenshot({ path: path.join(output, "running.png") });
  await page.getByRole("button", { name: "停止生成" }).click();
  await page.waitForFunction(() => document.querySelector("textarea")?.value === "!echo held mock-hold"
    && ![...document.querySelectorAll(".conversation-scroll .message:not([data-leaving]) .shell-prompt-code")].some(node => node.textContent === "echo held mock-hold"),
    undefined, { timeout: 15000 });
  // Once Claude Code's answer to the stop is read too (the next reads), it stays so.
  await page.waitForFunction(() => document.querySelector(".session-row.active")?.dataset.status !== "working", undefined, { timeout: 15000 });
  await page.waitForTimeout(800);
  assert.equal(await turnOf("echo held mock-hold"), undefined, "its bubble is gone, as Claude Code took it back");
  await input().fill("!echo changed after stop");
  await page.getByRole("button", { name: "发送消息", exact: true }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.shell-output[data-shell-state="done"]')].at(-1)?.textContent === "changed after stop", undefined, { timeout: 30000 });
  await idle();
  turn = await turnOf("echo changed after stop");
  assert.deepEqual([turn.count, turn.prompt.source, turn.reply.shell], [1, "jsonl", "done"]);
  assert.equal(await page.locator('.message[data-source="pending"]').count(), 0);

  // 6. Search (body only, the default) finds the command and what it printed.
  await page.locator(".conversation-scroll").focus();
  await page.keyboard.press(`${primary}+F`);
  const search = page.locator(".conversation-search");
  await search.getByRole("textbox", { name: "在对话中搜索" }).fill("to-stderr");
  await page.waitForFunction(() => /\/2$/u.test(document.querySelector(".conversation-search-count")?.textContent ?? ""), undefined, { timeout: 10000 });
  await search.getByRole("textbox", { name: "在对话中搜索" }).fill("green line");
  await page.waitForFunction(() => document.querySelector(".conversation-search-count")?.textContent === "1/1", undefined, { timeout: 10000 });
  report.searchCurrent = await page.evaluate(() => [...CSS.highlights.get("lectern-search-current")][0]?.startContainer.parentElement?.closest(".shell-output-text") !== null);
  assert.equal(report.searchCurrent, true, "the match is in the output");
  await search.getByRole("textbox", { name: "在对话中搜索" }).press("Escape");
  await page.screenshot({ path: path.join(output, "end.png") });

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
