import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, realpath, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron, resizeWindow } from "./fixtures/electron.mjs";
import { closePane, toggleDirection } from './fixtures/split.mjs';

const root = await realpath(
  await mkdtemp(path.join(os.tmpdir(), "lectern-desk-")),
);
const privateServer = createPrivateTmux(root);
const profile = path.join(root, "profile"),
  config = path.join(root, "claude");
const output = path.resolve("test-results", "workbench-" + Date.now());
await mkdir(output, { recursive: true });
await mkdir(profile);
const env = {
  ...privateServer.env, LECTERN_LOCALE: 'zh-CN',
  LECTERN_USER_DATA: profile,
  CLAUDE_CONFIG_DIR: config,
  LECTERN_DIAGNOSTIC_CONTENT: "0",
  LECTERN_LOG_DIR: path.join(root, "logs"),
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.LECTERN_DEV_URL;
const ids = [randomUUID(), randomUUID(), randomUUID()];
const workspaces = [];
for (const [i, name] of ["设计稿", "开发笔记"].entries()) {
  const cwd = path.join(root, "work" + i);
  const ws = { id: "work" + i, name, kind: "local", cwd };
  workspaces.push(ws);
  const project = path.join(
    config,
    "projects",
    cwd.replace(/[^a-z0-9-]/gi, "-"),
  );
  await mkdir(cwd);
  await mkdir(project, { recursive: true });
  for (const index of i === 0 ? [0, 1] : [2]) {
    const sid = ids[index],
      ts = new Date().toISOString(),
      uuid = randomUUID(), toolCall = randomUUID(), toolResult = randomUUID();
    const records = [
      {
        type: "user",
        uuid,
        sessionId: sid,
        cwd,
        timestamp: ts,
        message: { role: "user", content: "测试项目 " + index },
      },
      {
        type: "assistant", uuid: toolCall, parentUuid: uuid, sessionId: sid, cwd, timestamp: ts,
        message: { id: randomUUID(), role: "assistant", stop_reason: "tool_use",
          content: [{ type: "tool_use", id: "read-1", name: "Read", input: { file_path: "README.md" } }] },
      },
      {
        type: "user", uuid: toolResult, parentUuid: toolCall, sessionId: sid, cwd, timestamp: ts,
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: "read-1", content: "项目说明" }] },
      },
      {
        type: "assistant",
        uuid: randomUUID(),
        parentUuid: toolResult,
        sessionId: sid,
        cwd,
        timestamp: ts,
        message: {
          id: randomUUID(),
          role: "assistant",
          content: [{ type: "text", text: "独立历史回复 " + index }],
          stop_reason: "end_turn",
        },
      },
    ];
    await writeFile(
      path.join(project, sid + ".jsonl"),
      records.map((r) => JSON.stringify(r)).join("\n") + "\n",
    );
  }
}
await writeFile(
  path.join(profile, "workspaces.json"),
  JSON.stringify(workspaces),
);
let app, page;
const errors = [],
  results = {};
const pane = (view) => page.locator('.desk-pane[data-view="' + view + '"]');
const row = (i) =>
  page.locator('.session-row[data-session-id="' + ids[i] + '"]');
async function launch() {
  const exe = process.argv[2];
  app = await _electron.launch({
    env,
    args: exe ? [] : ["."],
    ...(exe && { executablePath: path.resolve(exe) }),
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(11000);
  page.on("pageerror", (e) => errors.push(e.message));
  await resizeWindow(app, page, 1440, 920);
  await page.locator(".sidebar-tree .workspace-row").first().waitFor();
}
async function expectText(view, i) {
  await pane(view)
    .getByText("独立历史回复 " + i, { exact: true })
    .waitFor();
}
async function openingAnimations(trigger, selector) {
  await page.evaluate(selector => {
    window.__openingAnimations = undefined;
    // Read the animation as the dialog opens, before a busy runner can miss it.
    const observer = new MutationObserver(() => {
      const dialog = document.querySelector(`${selector}:modal`);
      if (!dialog) return;
      observer.disconnect();
      window.__openingAnimations = dialog.getAnimations().filter(animation => animation instanceof CSSAnimation)
        .map(animation => ({ name: animation.animationName, frames: animation.effect.getKeyframes() }));
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
  }, selector);
  await trigger.click();
  await page.locator(`${selector}:modal`).waitFor({ state: "attached" });
  return page.evaluate(() => window.__openingAnimations);
}
function assertOpaqueEntry(motion) {
  assert.deepEqual(motion.map(animation => animation.name), ["dialog-in"]);
  const frames = motion[0].frames;
  assert.ok(frames.every(frame => frame.opacity === undefined || Number(frame.opacity) === 1),
    "The modal stays opaque throughout its opening animation");
  assert.ok(frames.some(frame => /translate|scale/.test(frame.transform ?? "")) &&
    new Set(frames.map(frame => frame.transform)).size > 1, "The modal still moves or scales on entry");
}
async function waitForStableLayout(locator) {
  await locator.evaluate(el => new Promise((resolve, reject) => {
    const popup = el.closest("dialog, [popover], .desktop-settings") ?? el;
    let previous, frame;
    const timeout = setTimeout(() => {
      cancelAnimationFrame(frame);
      reject(new Error("Timed out waiting for the popup layout to settle"));
    }, 5000);
    // A transform on the popup also affects the measured bounds of its children.
    function measure() {
      const positions = [popup, el].map(node => node.getBoundingClientRect())
        .flatMap(rect => [rect.x, rect.y, rect.width, rect.height]);
      const animating = popup.getAnimations({ subtree: true })
        .some(animation => animation.pending || animation.playState === "running");
      if (!animating && previous?.every((value, index) => value === positions[index])) {
        clearTimeout(timeout);
        resolve();
        return;
      }
      previous = animating ? undefined : positions;
      frame = requestAnimationFrame(measure);
    }
    frame = requestAnimationFrame(measure);
  }));
}
// Rows that follow the interface font size: a sidebar conversation and folder, and one
// line of reply text in the primary pane. Their heights scale with it, so a smaller font
// leaves no extra space between the rows.
async function measureRows() {
  const rows = await page.evaluate(() => {
    const height = selector => document.querySelector(selector).getBoundingClientRect().height;
    return { font: parseFloat(getComputedStyle(document.documentElement).fontSize),
      session: height('.sidebar-tree .session-row'), folder: height('.sidebar-tree .workspace-row') };
  });
  const line = await pane("primary").getByText("独立历史回复 0", { exact: true }).boundingBox();
  return { ...rows, line: line.height };
}
function expectScaledRows(rows, base) {
  for (const key of ["session", "folder", "line"]) {
    const expected = base[key] * rows.font / base.font;
    assert.ok(Math.abs(rows[key] - expected) <= 1,
      `${key} row at ${rows.font}px: ${rows[key]}px, expected ${expected.toFixed(2)}px (${base[key]}px at ${base.font}px)`);
  }
}
async function savePrefs(patch) {
  await page.evaluate(patch => {
    const key = "lectern.desktop.preferences.v1";
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), ...patch }));
  }, patch);
  await page.reload();
  await expectText("primary", 0);
}
// Row spacing: a sidebar conversation, a setting and a right-click menu item, with their font
// sizes, and one line of reply text (its height belongs to the chat line height).
async function measureSpacing() {
  const measured = await page.evaluate(() => {
    const session = document.querySelector(".sidebar-tree .session-row");
    return { root: parseFloat(getComputedStyle(document.documentElement).fontSize),
      session: session.getBoundingClientRect().height, sessionFont: parseFloat(getComputedStyle(session).fontSize) };
  });
  measured.line = (await pane("primary").getByText("独立历史回复 0", { exact: true }).boundingBox()).height;
  await row(0).click({ button: "right" });
  const menu = page.locator(".context-menu:popover-open");
  const menuItem = menu.getByRole("menuitem").first();
  await waitForStableLayout(menuItem);
  Object.assign(measured, await menuItem.evaluate(el => {
    const style = getComputedStyle(el);
    return { menu: el.getBoundingClientRect().height, menuFont: parseFloat(style.fontSize),
      menuPad: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) };
  }));
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "界面与连接设置" }).click();
  const settingsPane = page.getByRole("region", { name: "设置", exact: true });
  const slider = settingsPane.getByRole("slider", { name: "界面行距" });
  const navRow = settingsPane.locator(".settings-toc-btn").first();
  await waitForStableLayout(navRow);
  Object.assign(measured, await navRow.evaluate(el => ({
    setting: el.getBoundingClientRect().height,
    settingFont: parseFloat(getComputedStyle(el).fontSize),
  })));
  measured.slider = await slider.evaluate(el => el.valueAsNumber);
  await settingsPane.getByRole("button", { name: "关闭设置" }).click();
  return measured;
}
function near(actual, expected, what) {
  assert.ok(Math.abs(actual - expected) <= 1, `${what}: ${actual}px, expected ${expected.toFixed(2)}px`);
}
const defaultLayout = { chat: 130, composer: 135, tool: 13, width: 1000 };
const customLayout = { chat: 120, composer: 190, tool: 18, width: 800 };
async function checkChatLayout(view, expected) {
  const measured = await pane(view).evaluate(el => {
    const element = selector => el.querySelector(selector);
    const width = selector => element(selector).getBoundingClientRect().width;
    const style = selector => getComputedStyle(element(selector));
    const linePercent = selector => Math.round(100 * parseFloat(style(selector).lineHeight) / parseFloat(style(selector).fontSize));
    const scroll = element('.conversation-scroll');
    return {
      user: linePercent('.user-text'), chat: linePercent('.message-content .markdown'),
      composer: linePercent('.composer textarea'), tool: parseFloat(style('.tool-block summary').fontSize),
      width: width('.conversation'), formWidth: width('.composer'), available: scroll.clientWidth,
      overflow: scroll.scrollWidth - scroll.clientWidth,
    };
  });
  assert.deepEqual([measured.user, measured.chat, measured.composer, measured.tool],
    [expected.chat, expected.chat, expected.composer, expected.tool]);
  assert.equal(measured.overflow, 0, `${view} transcript exceeds its viewport`);
  assert.ok(measured.width <= expected.width && measured.width < measured.available);
  assert.ok(Math.abs(measured.formWidth - measured.width) <= 8, 'The transcript and composer columns align');
  if (measured.available >= expected.width + 72) assert.equal(measured.width, expected.width);
  return measured.width;
}
// Drag a sidebar conversation over the workspace; `inspect` reads the drop zones
// before releasing on `edge` (or anywhere, when no zone is offered).
async function dragChat(i, edge, inspect) {
  const src = await row(i).boundingBox(),
    dest = await page.locator(".split-workspace").first().boundingBox();
  const x = src.x + Math.min(src.width * 0.4, 60),
    y = src.y + src.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    await page.mouse.move(x + 12, y + 1, { steps: 4 });
    await page.mouse.move(
      dest.x + dest.width * 0.55,
      dest.y + dest.height * 0.45,
      { steps: 12 },
    );
    await page.mouse.move(
      dest.x + dest.width * 0.56,
      dest.y + dest.height * 0.45,
    );
    if (!edge) {
      await page.locator(".split-drop-hint").waitFor();
      if (inspect) await inspect();
      return;
    }
    const zone = page.locator(".split-drop." + edge);
    await zone.waitFor();
    if (inspect) await inspect();
    const box = await zone.boundingBox();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5, {
      steps: 8,
    });
    await page.mouse.move(box.x + box.width * 0.51, box.y + box.height * 0.5);
  } finally {
    await page.mouse.up();
  }
}
try {
  await launch();
  await row(0).click();
  await expectText("primary", 0);
  const defaultRows = await measureRows();
  assert.equal(defaultRows.font, 18, "the default interface font size");
  // The folder's newest conversation opened at launch has a tab too: closing the others leaves this one alone.
  const shownTab = page.locator('.window-tabs .chat-tab[data-shown]');
  if (await page.locator('.window-tabs .chat-tab').count() > 1) {
    await shownTab.click({ button: "right" });
    await page.getByRole("menuitem", { name: "关闭其他页签" }).click();
    await page.waitForFunction(() => document.querySelectorAll('.window-tabs .chat-tab').length === 1);
  }
  await expectText("primary", 0);
  // One conversation on screen: dragging it cannot split off a copy of itself.
  await dragChat(0, null, async () => {
    assert.equal(await page.locator(".split-drop").count(), 0);
    assert.match(await page.locator(".split-drop-hint").innerText(), /已经在显示/);
    await page.screenshot({ path: path.join(output, "drop-itself.png") });
  });
  await page.locator(".split-drop-hint").waitFor({ state: "detached" });
  assert.equal(await pane("secondary").count(), 0, "still one pane");
  await dragChat(1, "right");
  await expectText("primary", 0);
  await expectText("secondary", 1);
  // Two conversations: one of them on its own side changes nothing, on the other side merges back to it alone.
  const zones = async () => page.locator(".split-drop").evaluateAll(els => els.map(el => [el.dataset.dropPlan, el.textContent]));
  await dragChat(1, "right", async () => assert.deepEqual(await zones(), [["merge", "合并为单屏"], ["none", "已在右侧"]]));
  await expectText("primary", 0);
  await expectText("secondary", 1);
  await dragChat(0, "right", async () => {
    assert.deepEqual(await zones(), [["none", "已在左侧"], ["merge", "合并为单屏"]]);
    await page.screenshot({ path: path.join(output, "drop-merge.png") });
  });
  await pane("secondary").waitFor({ state: "detached" });
  await expectText("primary", 0);
  // The merged pane keeps both conversations as tabs; the moved one shows.
  assert.deepEqual(await page.locator('.window-tabs .chat-tab').count(), 2);
  results.dragMerge = true;
  await dragChat(1, "right");
  await expectText("primary", 0);
  await expectText("secondary", 1);
  // Clicking a conversation the other pane shows moves the focus there instead of opening a copy.
  const activePane = () => page.locator('.desk-pane[data-active="true"]').getAttribute("data-view");
  assert.equal(await activePane(), "secondary");
  await row(0).click();
  await page.waitForFunction(() => document.querySelector('.desk-pane[data-view="primary"]')?.dataset.active === "true");
  await expectText("secondary", 1);
  await row(1).click();
  await page.waitForFunction(() => document.querySelector('.desk-pane[data-view="secondary"]')?.dataset.active === "true");
  await expectText("primary", 0);
  results.dragSplit = true;
  const handle = page.getByRole("separator", { name: "调整分屏比例" });
  const before = await handle.boundingBox();
  await page.mouse.move(
    before.x + before.width / 2,
    before.y + before.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(before.x + 85, before.y + before.height / 2, {
    steps: 7,
  });
  await page.mouse.up();
  const ratio = +(await handle.getAttribute("aria-valuenow"));
  assert.ok(ratio > 53);
  results.dragRatio = ratio;
  await toggleDirection(page);
  assert.equal(await handle.getAttribute("aria-orientation"), "horizontal");
  await toggleDirection(page);
  await page
    .getByRole("button", { name: "展开 开发笔记", exact: true })
    .click();
  await row(2).click();
  await expectText("secondary", 2);
  await expectText("primary", 0);
  await page.getByLabel("筛选项目和对话").fill("设计稿");
  assert.equal(await page.locator(".workspace-row").count(), 1);
  await page.getByLabel("筛选项目和对话").fill("");
  const openSettings = () => page.getByRole("button", { name: "界面与连接设置" });
  await openSettings().click();
  const settings = page.getByRole("region", { name: "设置", exact: true });
  await settings.waitFor();
  // Switching across every top-level category keeps the settings pane's size stable and scrollable inside the stream.
  const tabSizes = [];
  for (const tab of ["常用设置", "外观与界面", "对话与预览", "会话与 CLI", "机器与项目", "账号", "回收站", "外观与界面"]) {
    await settings.locator("nav").getByRole("button", { name: tab, exact: true }).click();
    await waitForStableLayout(settings.locator(".settings-stream"));
    tabSizes.push(await settings.evaluate(el => {
      const box = el.getBoundingClientRect(), stream = el.querySelector(".settings-stream");
      return { width: Math.round(box.width), height: Math.round(box.height),
        scrolls: getComputedStyle(stream).overflowY === "auto" && stream.getBoundingClientRect().bottom <= box.bottom + 1 };
    }));
  }
  assert.equal(new Set(tabSizes.map(size => `${size.width}x${size.height}`)).size, 1, JSON.stringify(tabSizes));
  assert.ok(tabSizes.every(size => size.scrolls), "the settings stream scrolls within its pane");
  // Pressing an icon key scales it down (the scale property), releasing springs it back; leaving before release
  // is no click, so the settings tab stays open.
  const closeKey = settings.getByRole("button", { name: "关闭设置", exact: true });
  const scaleOf = () => closeKey.evaluate(el => getComputedStyle(el).scale);
  const keyBox = await closeKey.boundingBox();
  await page.mouse.move(keyBox.x + keyBox.width / 2, keyBox.y + keyBox.height / 2);
  await page.mouse.down();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.settings-close-btn')).scale === "0.92");
  await page.mouse.move(keyBox.x - 200, keyBox.y + 200);
  await page.mouse.up();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.settings-close-btn')).scale === "none");
  assert.equal(await scaleOf(), "none");
  await settings.waitFor();
  await settings.getByLabel("界面主题").selectOption("dark");
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  // UI v3 (V09): a picker is still a select (selectOption() above), drawn by the app: its list is the app's menu.
  assert.deepEqual(await settings.getByLabel("界面主题").evaluate(el => [el.classList.contains("picker"), getComputedStyle(el).appearance]),
    [true, "base-select"]);
  await settings.getByLabel("界面字号").focus();
  await page.keyboard.press("ArrowRight");
  await settings.getByLabel("输入框最大高度").focus();
  await page.keyboard.press("ArrowRight");
  // Search and @modified filter find the edited settings immediately.
  const searchBox = settings.getByRole("searchbox", { name: "搜索设置" });
  await searchBox.fill("预览页签");
  await settings.locator('[data-setting-id="previewTabs"]').waitFor();
  await searchBox.fill("");
  await settings.getByRole("button", { name: /仅看已修改/ }).click();
  await settings.locator('[data-setting-id="theme"]').waitFor();
  await settings.locator('[data-setting-id="fontSize"]').waitFor();
  await settings.getByRole("button", { name: /仅看已修改/ }).click();
  await settings.locator("nav").getByRole("button", { name: "聊天排版", exact: true }).click();
  await checkChatLayout("primary", defaultLayout);
  const preview = settings.locator(".pref-preview-column");
  await waitForStableLayout(preview);
  const initialPreviewWidth = (await preview.boundingBox()).width;
  await settings.getByRole("slider", { name: "对话行高" }).press("Home");
  await checkChatLayout("primary", { ...defaultLayout, chat: 120 });
  await settings.getByRole("slider", { name: "输入框行高" }).press("End");
  await settings.getByRole("slider", { name: "工具提示字号" }).press("End");
  await settings.getByRole("slider", { name: "对话正文宽度" }).press("Home");
  await waitForStableLayout(preview);
  assert.ok((await preview.boundingBox()).width < initialPreviewWidth);
  assert.equal(await preview.locator("summary").evaluate(el => getComputedStyle(el).fontSize), "18px");
  await checkChatLayout("primary", customLayout);
  // UI v3 (V08, T04): a switch stays a checkbox (its role, check() and uncheck()), drawn by the app.
  await settings.locator("nav").getByRole("button", { name: "侧栏与页签", exact: true }).click();
  const previewTabs = settings.getByRole("checkbox", { name: "预览页签", exact: true });
  const savedPreviewTabs = () => page.evaluate(() => JSON.parse(localStorage.getItem("lectern.desktop.preferences.v1")).previewTabs);
  assert.equal(await previewTabs.evaluate(el => getComputedStyle(el).appearance), "none");
  assert.equal(await previewTabs.isChecked(), true, "preview tabs are on by default");
  await previewTabs.uncheck();
  assert.equal(await savedPreviewTabs(), false);
  await previewTabs.check();
  assert.equal(await savedPreviewTabs(), true);
  await settings.locator("nav").getByRole("button", { name: "机器与项目", exact: true }).click();
  await settings.getByRole("button", { name: "添加 SSH 连接" }).click();
  await settings.getByLabel("连接名称").fill("开发主机");
  await settings.getByLabel("SSH 主机", { exact: true }).fill("dev-lab");
  await settings.getByLabel("端口").fill("2222");
  await settings.getByRole("button", { name: "保存连接" }).click();
  assert.ok(await settings.getByRole("heading", { name: "本地", exact: true }).isVisible());
  await settings.getByRole("button", { name: "上移 开发笔记" }).click();
  await settings.getByRole("button", { name: "关闭设置" }).click();
  await checkChatLayout("secondary", customLayout);
  assert.equal(
    await page
      .locator(".workspace-row")
      .first()
      .getAttribute("data-workspace-id"),
    "work1",
  );
  const machine = page.locator('.machine-section[aria-label="开发主机"]');
  await machine.getByText("尚未添加项目文件夹").waitFor();
  assert.equal(await machine.locator(".workspace-row").count(), 0);
  // A folder is added on that machine: the dialog is bound to it.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const addFolder = machine.getByRole("button", { name: "在 开发主机 添加项目文件夹", exact: true });
  assertOpaqueEntry(await openingAnimations(addFolder, ".workspace-modal"));
  await page.emulateMedia({ reducedMotion: null });
  const dialog = page.getByRole("dialog", { name: "添加项目文件夹" });
  assert.equal(await dialog.locator(".machine-endpoint").innerText(), "开发主机");
  assert.equal(await dialog.getByLabel("SSH 主机").count(), 0, "host and port come from the machine");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.deepEqual(await openingAnimations(addFolder, ".workspace-modal"), [], "The folder dialog honors reduced motion");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await page.emulateMedia({ reducedMotion: null });
  results.profileReused = true;
  await page.screenshot({ path: path.join(output, "split-dark.png") });
  await app.close();
  app = undefined;
  await launch();
  await expectText("primary", 0);
  await expectText("secondary", 2);
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  assert.equal(
    Math.round(
      await page
        .locator("html")
        .evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
    ),
    19,
  );
  assert.equal(
    await page
      .locator(".workspace-row")
      .first()
      .getAttribute("data-workspace-id"),
    "work1",
  );
  assert.equal(
    +(await page
      .getByRole("separator", { name: "调整分屏比例" })
      .getAttribute("aria-valuenow")),
    ratio,
  );
  await checkChatLayout("primary", customLayout);
  // 保持横向分屏，并让右侧实际更窄；再缩小会自动改成上下分屏。
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1160, 740));
  await page.waitForFunction(() => window.innerWidth === 1160 && document.querySelector('.split-workspace')?.dataset.direction === 'columns');
  assert.ok(await checkChatLayout("secondary", customLayout) < customLayout.width, 'The narrow split must fit within its pane');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 920));
  await closePane(page, "secondary");
  await expectText("primary", 0);
  assert.equal(await pane("secondary").count(), 0);
  results.restored = true;
  // A saved font size is restored; missing layout fields take their defaults
  // and invalid ones are bounded field by field.
  for (const saved of [16, 15]) {
    await page.evaluate(
      ({ saved }) => {
        const key = "lectern.desktop.preferences.v1";
        const prefs = JSON.parse(localStorage.getItem(key));
        prefs.fontSize = saved;
        if (saved === 16) {
          for (const field of ['chatLineHeight', 'composerLineHeight', 'toolSummaryFontSize', 'conversationWidth']) delete prefs[field];
        } else {
          Object.assign(prefs, { chatLineHeight: '160', composerLineHeight: 151, toolSummaryFontSize: 40, conversationWidth: -1 });
        }
        localStorage.setItem(key, JSON.stringify(prefs));
      },
      { saved },
    );
    await page.reload();
    await expectText("primary", 0);
    assert.equal(
      await page
        .locator("html")
        .evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
      saved,
    );
    expectScaledRows(await measureRows(), defaultRows);
    await checkChatLayout('primary', saved === 16 ? defaultLayout :
      { chat: 130, composer: 150, tool: 18, width: 800 });
  }
  await page.getByRole("button", { name: "界面与连接设置" }).click();
  const layoutSettings = page.getByRole("region", { name: "设置", exact: true });
  await layoutSettings.locator("nav").getByRole("button", { name: "聊天排版", exact: true }).click();
  const chatLayoutCard = layoutSettings.locator('[data-setting-id="chatLayout"]');
  await chatLayoutCard.hover();
  await chatLayoutCard.getByRole("button", { name: "恢复默认", exact: true }).click();
  await layoutSettings.getByRole("button", { name: "关闭设置" }).click();
  await page.reload();
  await expectText("primary", 0);
  await checkChatLayout("primary", defaultLayout);
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  // Row spacing multiplies with the font size's scale: rows with a set height and a menu item's
  // vertical padding grow or shrink with it, its text line and every font size stay.
  await savePrefs({ fontSize: 18, rowSpacing: 100 });
  const spacing = await measureSpacing();
  assert.deepEqual([spacing.root, spacing.slider, spacing.session, spacing.setting, spacing.menuPad], [18, 100, 30, 30, 12],
    "100% keeps the rows' pixels");
  assert.equal(spacing.session, defaultRows.session);
  for (const [percent, font] of [[80, 20], [80, 18], [150, 18], [150, 15]]) {
    await savePrefs({ fontSize: font, rowSpacing: percent });
    const at = await measureSpacing(), scale = font / 18, both = scale * percent / 100, what = `${percent}% at ${font}px`;
    assert.equal(at.slider, percent);
    assert.equal(at.root, font, what);
    for (const key of ["sessionFont", "menuFont", "settingFont"])
      assert.ok(Math.abs(at[key] - spacing[key] * scale) < 0.01, `${key} ${what}: ${at[key]}px`);
    near(at.session, spacing.session * both, `conversation row ${what}`);
    near(at.setting, spacing.setting * both, `setting row ${what}`);
    near(at.menuPad, spacing.menuPad * both, `menu item padding ${what}`);
    near(at.menu - at.menuPad, (spacing.menu - spacing.menuPad) * scale, `menu item text line ${what}`);
    near(at.line, defaultRows.line * scale, `reply text line ${what}`);
  }
  // The slider applies at once; single-item Reset returns font size and row spacing to defaults.
  await page.getByRole("button", { name: "界面与连接设置" }).click();
  const appearance = page.getByRole("region", { name: "设置", exact: true });
  const slider = appearance.getByRole("slider", { name: "界面行距" });
  await slider.press("Home");
  assert.equal(await slider.getAttribute("aria-valuetext"), "80%");
  assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue("--ui-spacing")), "0.8");
  if (!await page.locator("#workspace-sidebar").isVisible()) await page.locator(".nav-handle").click();
  near(await row(0).evaluate(el => el.getBoundingClientRect().height), spacing.session * 15 / 18 * 0.8, "row at 80% after the slider");
  await page.screenshot({ path: path.join(output, "row-spacing-80.png") });
  for (const id of ["fontSize", "rowSpacing"]) {
    const card = appearance.locator(`[data-setting-id="${id}"]`);
    await card.hover();
    await card.getByRole("button", { name: "恢复默认", exact: true }).click();
  }
  assert.equal(await slider.evaluate(el => el.valueAsNumber), 100);
  // Per-CLI auto-compact thresholds: search all 3, preview env/flag, validate invalid Codex %, persist & reset.
  const search = appearance.getByRole("searchbox", { name: "搜索设置" });
  await search.fill("自动压缩阈值");
  for (const id of ["claudeAutoCompact", "agyAutoCompact", "codexAutoCompact"])
    await appearance.locator(`[data-setting-id="${id}"]`).waitFor();
  const claudeCompact = appearance.locator('[data-auto-compact-cli="claude"]');
  const agyCompact = appearance.locator('[data-auto-compact-cli="agy"]');
  const codexCompact = appearance.locator('[data-auto-compact-cli="codex"]');
  await claudeCompact.fill("200K");
  assert.equal(await appearance.locator('[data-setting-id="claudeAutoCompact"] .vsc-compact-preview').innerText(), "CLAUDE_CODE_AUTO_COMPACT_WINDOW=200000");
  await agyCompact.fill("300K");
  assert.equal(await appearance.locator('[data-setting-id="agyAutoCompact"] .vsc-compact-preview').innerText(), "AGY_CLI_AUTO_COMPACT_OVERRIDE=300K");
  await codexCompact.fill("80%");
  await codexCompact.blur();
  await appearance.locator('[data-setting-id="codexAutoCompact"] [role="alert"]').waitFor();
  await codexCompact.fill("180K");
  assert.equal(await appearance.locator('[data-setting-id="codexAutoCompact"] .vsc-compact-preview').innerText(), "-c model_auto_compact_token_limit=180000");
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("lectern.desktop.preferences.v1")).autoCompactThresholds),
    { claude: "200K", agy: "300K", codex: "180K" });
  for (const id of ["claudeAutoCompact", "agyAutoCompact", "codexAutoCompact"]) {
    const card = appearance.locator(`[data-setting-id="${id}"]`);
    await card.hover();
    await card.getByRole("button", { name: "恢复默认", exact: true }).click();
  }
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("lectern.desktop.preferences.v1")).autoCompactThresholds),
    { claude: "", agy: "", codex: "" });
  await search.fill("");
  await appearance.getByRole("button", { name: "关闭设置" }).click();
  await page.reload();
  await expectText("primary", 0);
  assert.equal(await row(0).evaluate(el => el.getBoundingClientRect().height), spacing.session);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("lectern.desktop.preferences.v1")).rowSpacing), 100);
  results.rowSpacing = true;
  results.chatLayout = true;
  results.fontPreferences = true;
  results.rowsFollowFontSize = true;
  assert.deepEqual(errors, []);
  results.success = true;
} catch (e) {
  results.success = false;
  results.error = String(e.stack || e);
  await page
    ?.screenshot({ path: path.join(output, "failure.png") })
    .catch(() => {});
  process.exitCode = 1;
} finally {
  await app?.close();
  privateServer.killAll();
  await rm(root, { force: true, recursive: true });
  await writeFile(
    path.join(output, "report.json"),
    JSON.stringify(results, null, 2),
  );
  console.log(JSON.stringify({ output, ...results }));
}
