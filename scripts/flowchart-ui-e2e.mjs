// Offline desktop e2e for Mermaid flowchart rendering in Markdown replies:
// inline SVG layout (TD with styles + LR with dotted labels + subgraph/cycle),
// non-flowchart Mermaid graceful fallback, source/diagram toggle, copy, and zoom modal.
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { _electron as electron } from './fixtures/electron.mjs';

const profile = await mkdtemp(path.join(tmpdir(), 'lectern-flowchart-e2e-'));
const env = { ...process.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_NODE_BINARY: process.execPath };
delete env.ELECTRON_RUN_AS_NODE; delete env.LECTERN_DEV_URL;

const HTTP_FLOW = `flowchart TD
    A([收到 HTTP 请求]) --> B{鉴权是否通过？}
    B -->|否| C[返回 401 / 403]
    B -->|是| D{缓存是否命中？}
    D -->|命中| E[读取缓存]
    D -->|未命中| F[查询数据库]
    F --> G[写入缓存]
    E --> H[返回 200 和响应数据]
    G --> H
    C --> I([请求结束])
    H --> I

    style A fill:#dbeafe,stroke:#2563eb
    style B fill:#fef3c7,stroke:#d97706
    style D fill:#fef3c7,stroke:#d97706
    style C fill:#fee2e2,stroke:#dc2626
    style E fill:#dcfce7,stroke:#16a34a
    style F fill:#ede9fe,stroke:#7c3aed
    style G fill:#ede9fe,stroke:#7c3aed
    style H fill:#dcfce7,stroke:#16a34a
    style I fill:#dbeafe,stroke:#2563eb`;

const LR_FLOW = `flowchart LR
    subgraph worker [异步处理流水线]
      A[输入准备] --> B[N 个 VLM worker]
      B --> Q[(有界队列)]
      Q --> C[M 个 SAM worker]
      C -->|重试| B
    end
    C --> D([输出结果])
    B -.结果副本.-> W[独立落盘]`;

const FALLBACK_SEQ = `sequenceDiagram
    Client->>Server: GET /api
    Server-->>Client: 200 OK`;

const markdown = [
  '下面是用 Mermaid 绘制的 HTTP 请求流程图：',
  '',
  '```mermaid',
  HTTP_FLOW,
  '```',
  '',
  '横向带子图和回退环路的流水线：',
  '',
  '```mermaid',
  LR_FLOW,
  '```',
  '',
  '非流程图 Mermaid 自动退回代码块：',
  '',
  '```mermaid',
  FALLBACK_SEQ,
  '```',
].join('\n');

let app;
try {
  app = await electron.launch({ args: ['.', '--demo'], env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  await page.locator('.message-assistant').first().waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 900));

  const { file, sessionId, cwd } = await page.evaluate(async () => {
    const [ws] = await window.desktop.listWorkspaces();
    const [session] = (await window.desktop.discover(ws.id)).sessions;
    return { file: session.path, cwd: ws.cwd, sessionId: session.id };
  });

  const user = { uuid: randomUUID(), sessionId, cwd, type: 'user', message: { role: 'user', content: '请画一个 HTTP 请求处理流程图' } };
  const assistant = { uuid: randomUUID(), parentUuid: user.uuid, sessionId, cwd, type: 'assistant', message: {
    role: 'assistant', id: randomUUID(), stop_reason: 'end_turn', content: markdown,
  } };
  await appendFile(file, `${JSON.stringify(user)}\n${JSON.stringify(assistant)}\n`);

  const blocks = page.locator('.flowchart-block');
  await blocks.first().waitFor();
  assert.equal(await blocks.count(), 2, 'two valid flowcharts render as FlowchartBlock');

  // Verify the first flowchart (TD) nodes, edges, and styles.
  const firstSvg = blocks.nth(0).locator('.flowchart-svg');
  assert.equal(await firstSvg.locator('.flowchart-node').count(), 9, 'HTTP flow renders all 9 nodes');
  assert.equal(await firstSvg.locator('.flowchart-edge').count(), 10, 'HTTP flow renders all 10 edges');
  assert.equal(await firstSvg.locator('.flowchart-edge-label').count(), 4, 'HTTP flow renders all 4 edge labels');
  assert.ok((await firstSvg.textContent())?.includes('收到 HTTP 请求'));
  assert.ok((await firstSvg.textContent())?.includes('返回 200 和响应数据'));

  // Verify the second flowchart (LR + subgraph + cycle + dotted inline label).
  const secondSvg = blocks.nth(1).locator('.flowchart-svg');
  assert.equal(await secondSvg.locator('.flowchart-subgraph').count(), 1, 'subgraph rendered');
  assert.equal(await secondSvg.locator('.flowchart-node').count(), 6, 'LR flow renders all 6 nodes');

  // Verify non-flowchart Mermaid fell back cleanly to a regular code block.
  const fallbackPre = page.locator('.code-block:not(.flowchart-block) pre').filter({ hasText: 'sequenceDiagram' });
  assert.equal(await fallbackPre.count(), 1, 'sequenceDiagram falls back to normal CodeBlock');

  const shotDir = process.env.LECTERN_FLOWCHART_SHOTS;
  if (shotDir) {
    await mkdir(shotDir, { recursive: true });
    await blocks.nth(0).scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(shotDir, 'flowchart-light.png') });
    await blocks.nth(1).scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(shotDir, 'flowchart-lr-light.png') });
    await blocks.nth(0).scrollIntoViewIfNeeded();
  }

  // Toggle to source and back to diagram.
  const first = blocks.nth(0);
  await first.hover();
  await first.getByRole('button', { name: '显示源码', exact: true }).click();
  assert.equal(await first.getAttribute('data-flowchart-view'), 'source');
  assert.ok((await first.locator('pre').textContent())?.includes('flowchart TD'));
  await first.getByRole('button', { name: '显示渲染效果', exact: true }).click();
  assert.equal(await first.getAttribute('data-flowchart-view'), 'diagram');
  assert.equal(await first.locator('.flowchart-svg').count(), 1);

  // Copy source button marks copied.
  await first.getByRole('button', { name: '复制代码', exact: true }).click();
  await first.locator('.flowchart-btn[data-copied]').waitFor();

  // Open zoom dialog and verify zoom controls.
  await first.getByRole('button', { name: '放大查看', exact: true }).click();
  const dialog = page.locator('dialog.flowchart-zoom-dialog');
  await dialog.waitFor();
  const canvas = dialog.locator('.chat-image-canvas');
  const beforeZoom = Number(await canvas.getAttribute('data-zoom'));
  assert.ok(beforeZoom > 0, `initial zoom positive: ${beforeZoom}`);
  await dialog.getByRole('button', { name: '放大', exact: true }).click();
  const afterZoom = Number(await canvas.getAttribute('data-zoom'));
  assert.ok(afterZoom > beforeZoom, `zoom increased: ${beforeZoom} -> ${afterZoom}`);
  if (shotDir) {
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(shotDir, 'flowchart-zoom.png') });
  }
  await dialog.getByRole('button', { name: '关闭预览', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });

  if (shotDir) {
    // Switch to dark mode to verify pastel-fill contrast & dark-theme styling.
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await blocks.nth(0).scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shotDir, 'flowchart-dark.png') });
  }

  console.log('PASS: flowchart-ui-e2e (TD/LR/subgraph/cycle SVG, fallback, source toggle, copy, zoom lightbox)');
} finally {
  await app?.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
