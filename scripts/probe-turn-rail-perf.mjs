// npm run build && xvfb-run -a node scripts/probe-turn-rail-perf.mjs [packaged-executable]
// Manual probe (not in test-all): typing in a long conversation (300 turns appended to the demo's running one)
// while its snapshots come. A running pane is polled every 180–250 ms and each snapshot brings new message
// objects; this replays one (its last reply growing, as while it streams) every 180 ms for 12 s while typing
// in the input box, and reports input-to-frame latency, frame gaps and long tasks. Run it on two builds to
// compare. PROBE_REPLAY=0: typing only. PROBE_PROFILE=1: self time by function (build the renderer with
// `npx vite build --minify false` to read the names). PROBE_TURNS: the history's length.
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { randomUUID } from "node:crypto";
import { appendFile, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron, resizeWindow } from "./fixtures/electron.mjs";

const root = await realpath(await mkdtemp(path.join(tmpdir(), "ttp-")));
const privateServer = createPrivateTmux(root);
const env = { ...privateServer.env, LECTERN_LOCALE: "zh-CN", TMPDIR: root, LECTERN_USER_DATA: path.join(root, "profile"),
  CLAUDE_CONFIG_DIR: path.join(root, "claude"), LECTERN_NODE_BINARY: process.execPath, LECTERN_DIAGNOSTIC_CONTENT: "0" };
delete env.ELECTRON_RUN_AS_NODE; delete env.LECTERN_DEV_URL;
const TURNS = Number(process.env.PROBE_TURNS) || 300, START = 1700000000000;
const log = (...args) => console.log(new Date().toISOString().slice(11, 23), ...args);
let app, page;

const paragraph = i => `第 ${i} 段：这一段说明改动的原因、做法和验证结果，包含 \`code\`、**强调**和一个路径 src/a.ts。`.repeat(4);
/** A long history appended to the running demo conversation's file (its input box takes keys). */
async function seed(workspace, sessionId) {
  const project = path.join(await app.evaluate(() => process.env.CLAUDE_CONFIG_DIR), "projects", workspace.cwd.replace(/[^a-z0-9-]/gi, "-"));
  const file = path.join(project, sessionId + ".jsonl"), lines = [];
  const existing = await readFile(file, "utf8").catch(() => "");
  let parentUuid = existing.trim() ? JSON.parse(existing.trim().split("\n").at(-1)).uuid ?? null : null;
  const add = (type, content) => {
    const uuid = randomUUID();
    lines.push(JSON.stringify({ type, uuid, parentUuid, sessionId, cwd: workspace.cwd, timestamp: new Date(START + lines.length * 60_000).toISOString(),
      message: { role: type, content, ...(type === "assistant" && { id: uuid, stop_reason: "end_turn" }) } }));
    parentUuid = uuid;
  };
  for (let i = 0; i < TURNS; i++) {
    add("user", `问题 ${i}：` + "请检查这一部分并说明结果。".repeat(20));
    add("assistant", [{ type: "text", text: Array.from({ length: 12 }, (_, k) => paragraph(k)).join("\n\n") }]);
  }
  await appendFile(file, lines.join("\n") + "\n");
  return { sessionId, file, parentUuid };
}

try {
  const executable = process.argv[2];
  app = await _electron.launch({ args: executable ? ["--demo"] : [".", "--demo"], env, ...(executable && { executablePath: path.resolve(executable) }) });
  page = await app.firstWindow();
  page.setDefaultTimeout(60000);
  await resizeWindow(app, page, 1320, 840);
  await page.locator('.session-row.active[data-session-live="true"]').waitFor();
  // Keep the last snapshot the main process sends, to replay it.
  await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents, send = contents.send.bind(contents);
    contents.send = (channel, ...args) => { if (channel === "lectern:snapshot") globalThis.__probeSnapshot = args[0]; return send(channel, ...args); };
  });
  const [workspace] = await page.evaluate(() => window.desktop.listWorkspaces());
  const liveId = await page.locator('.session-row.active[data-session-live="true"]').getAttribute("data-session-id");
  await seed(workspace, liveId);
  await page.locator(".conversation-scroll").getByText(`问题 ${TURNS - 1}：`).waitFor();
  await app.evaluate(async total => { for (let i = 0; i < 600 && !globalThis.__probeSnapshot?.messages?.some(m => m.text.startsWith(`问题 ${total - 1}：`)); i++) await new Promise(r => setTimeout(r, 100)); }, TURNS);
  const loaded = await page.locator('.desk-pane[data-view="primary"] article.message-user').count();
  const messages = await app.evaluate(() => globalThis.__probeSnapshot?.messages?.length ?? 0);
  log("loaded prompts", loaded, "nodes", await page.evaluate(() => document.querySelectorAll("*").length), "snapshot messages", messages);
  const input = page.getByRole("textbox", { name: "发送给 Claude 的消息" });
  await input.click();
  await page.evaluate(() => {
    const probe = window.__probe = { keys: [], frames: [], long: [] };
    new PerformanceObserver(list => { for (const entry of list.getEntries()) probe.long.push(entry.duration); }).observe({ entryTypes: ["longtask"] });
    document.addEventListener("input", event => { const at = event.timeStamp; requestAnimationFrame(() => probe.keys.push(performance.now() - at)); }, true);
    let last = performance.now();
    const frame = now => { probe.frames.push(now - last); last = now; if (!probe.stop) requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
  });
  // PROBE_REPLAY=0: typing only.
  if (process.env.PROBE_REPLAY) await app.evaluate((_, count) => { globalThis.__probeReplay = count; }, Number(process.env.PROBE_REPLAY));
  // Replay: the last reply grows by 40 characters every 180 ms, as while it streams.
  const replay = app.evaluate(async ({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents, base = globalThis.__probeSnapshot;
    const reply = { id: base.messages.at(-1).id + ":probe", role: "assistant", text: "", tools: [], source: "preview", status: "streaming" };
    for (let i = 0; i < (globalThis.__probeReplay ?? 66); i++) {
      reply.text += "流式回复的一段文字，正在逐步出现在对话里。".repeat(2);
      contents.send("lectern:snapshot", { ...base, status: "working", messages: [...base.messages, reply] });
      await new Promise(r => setTimeout(r, 180));
    }
  });
  // PROBE_PROFILE=1: a CPU profile of the replay, self time by function (build the renderer with --minify false).
  const cdp = process.env.PROBE_PROFILE && await page.context().newCDPSession(page);
  if (cdp) { await cdp.send("Profiler.enable"); await cdp.send("Profiler.setSamplingInterval", { interval: 200 }); await cdp.send("Profiler.start"); }
  await input.pressSequentially("这是一段用来测量输入延迟的文字，一边打字一边接收快照更新。".repeat(2), { delay: 70 });
  await replay;
  if (cdp) {
    const { profile } = await cdp.send("Profiler.stop"), self = new Map(), byId = new Map(profile.nodes.map(node => [node.id, node]));
    profile.samples.forEach((id, i) => {
      const { functionName, url, lineNumber } = byId.get(id).callFrame, key = `${functionName || "(anonymous)"} ${url.split("/").pop()}:${lineNumber + 1}`;
      self.set(key, (self.get(key) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000);
    });
    for (const [key, ms] of [...self].sort((a, b) => b[1] - a[1]).slice(0, 25)) console.log(String(Math.round(ms)).padStart(6), "ms", key);
  }
  const result = await page.evaluate(() => {
    const probe = window.__probe; probe.stop = true;
    const stats = values => { const sorted = [...values].sort((a, b) => a - b), at = q => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? 0);
      return { n: values.length, p50: at(0.5), p95: at(0.95), max: Math.round(sorted.at(-1) ?? 0) }; };
    return { keys: stats(probe.keys), frames: stats(probe.frames), framesOver50: probe.frames.filter(v => v > 50).length,
      longTasks: probe.long.length, longTaskMs: Math.round(probe.long.reduce((a, b) => a + b, 0)) };
  });
  console.log(JSON.stringify({ turns: TURNS, loaded, ...result }));
} finally {
  await app?.close();
  privateServer.killAll();
  await rm(root, { recursive: true, force: true });
}
