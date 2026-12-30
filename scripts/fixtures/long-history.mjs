import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

// All callers use --demo. Keep the fixture beside that process's generated chat.
export async function seedLongHistory(app, workspace, turns = 40) {
  const config = await app.evaluate(() => process.env.CLAUDE_CONFIG_DIR);
  assert.equal(workspace.id, 'demo-local');
  assert.equal(config, path.join(path.dirname(workspace.cwd), 'claude-fixture'));
  assert.match(path.basename(path.dirname(workspace.cwd)), /^lectern-demo-/);
  const project = path.join(config, 'projects', workspace.cwd.replace(/[^a-z0-9-]/gi, '-'));
  const sessionId = randomUUID(), lines = [];
  let parentUuid = null;
  for (let i = 0; i < turns; i++) for (const role of ["user", "assistant"]) {
    const uuid = randomUUID();
    const text = role === "user" ? "问题 " + i : `回复 ${i}：` + "这一段文字足够长，窗口变窄时会折成更多行。".repeat(6 + (i % 4));
    const message = role === "user" ? { role, content: text } : { role, id: uuid, content: [{ type: "text", text }], stop_reason: "end_turn" };
    lines.push(JSON.stringify({ type: role, uuid, parentUuid, sessionId, cwd: workspace.cwd,
      timestamp: new Date(1700000000000 + lines.length * 1000).toISOString(), message }));
    parentUuid = uuid;
  }
  const file = path.join(project, sessionId + ".jsonl");
  await writeFile(file, lines.join("\n") + "\n", { flag: "wx" });
  return { sessionId, file };
}

export async function loadLongHistoryPages(page, turns, progress) {
  const messages = page.locator('.conversation-scroll .message');
  const older = page.locator('.history-page-control button:enabled');
  for (let pageIndex = 1; await messages.count() < turns * 2; pageIndex++) {
    const previous = await messages.count();
    await older.evaluate(button => button.click());
    await page.waitForFunction(n => document.querySelectorAll('.conversation-scroll .message').length > n,
      previous, { timeout: 90000 });
    if (progress && pageIndex % 5 === 0) progress({ pageIndex, messages: await messages.count() });
  }
}

/** A kept view can appear before its reader joins. Check that both ends
 * of the fully expanded conversation survived, then allow one more frame. */
export async function waitForLongHistory(page, turns) {
  await page.waitForFunction(n => {
    const rows = document.querySelectorAll('.conversation-scroll article.message');
    return rows.length === n * 2 && rows[0].textContent.includes('问题 0')
      && rows[rows.length - 1].textContent.includes('回复 ' + (n - 1) + '：');
  }, turns);
  await page.evaluate(() => new Promise(requestAnimationFrame));
}

/** Compare checkpoints in the same processes, outside the timed interaction.
 * A forced GC measures retained renderer JS. RSS can stay high due to other
 * Chromium allocations. No main-process GC is requested. */
export async function memorySampler(app, page) {
  const win = await app.browserWindow(page);
  const cdp = await page.context().newCDPSession(page);
  const pid = await app.evaluate(() => process.pid);
  const renderer = () => win.evaluate(w => w.webContents.getOSProcessId());
  const tab = await renderer();
  const mib = bytes => +(bytes / 1048576).toFixed(1);
  return async () => {
    await cdp.send('HeapProfiler.collectGarbage');
    const { usedSize, embedderHeapUsedSize, backingStorageSize } = await cdp.send('Runtime.getHeapUsage');
    const { documents, nodes, jsEventListeners } = await cdp.send('Memory.getDOMCounters');
    const main = await app.evaluate(() => ({ pid: process.pid, ...process.memoryUsage() }));
    assert.equal(main.pid, pid);
    assert.equal(await renderer(), tab);
    const memory = await app.evaluate(({ app: electron }, id) =>
      electron.getAppMetrics().find(item => item.pid === id).memory.workingSetSize, tab);
    return { documents, nodes, jsEventListeners, rendererHeapMiB: mib(usedSize), rendererMemoryMiB: mib(memory * 1024),
      ...(typeof embedderHeapUsedSize === 'number' && { embedderMiB: mib(embedderHeapUsedSize) }),
      ...(typeof backingStorageSize === 'number' && { backingMiB: mib(backingStorageSize) }),
      mainRssMiB: mib(main.rss), mainHeapMiB: mib(main.heapUsed), mainBuffersMiB: mib(main.arrayBuffers) };
  };
}
