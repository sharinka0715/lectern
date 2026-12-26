import assert from 'node:assert/strict';
import test from 'node:test';
import { contrastInkForFill, isFlowchartLanguage, parseFlowchart, sanitizeColor } from '../src/renderer/flowchart-parse';
import { layoutFlowchart, type FlowchartLayout } from '../src/renderer/flowchart-layout';

function assertValidLayout(layout: FlowchartLayout, label: string) {
  assert.ok(layout.width > 0 && layout.height > 0, `${label}: positive canvas`);
  for (const n of layout.nodes) {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y) && n.width > 0 && n.height > 0, `${label}: finite box for ${n.id}`);
    assert.ok(n.x >= 0 && n.y >= 0 && n.x + n.width <= layout.width + 1 && n.y + n.height <= layout.height + 1, `${label}: ${n.id} inside viewBox`);
  }
  // Zero pairwise node overlaps.
  for (let i = 0; i < layout.nodes.length; i++) {
    for (let j = i + 1; j < layout.nodes.length; j++) {
      const a = layout.nodes[i], b = layout.nodes[j];
      const overlapX = a.x < b.x + b.width - 1 && a.x + a.width > b.x + 1;
      const overlapY = a.y < b.y + b.height - 1 && a.y + a.height > b.y + 1;
      assert.equal(overlapX && overlapY, false, `${label}: nodes ${a.id} and ${b.id} overlap`);
    }
  }
  for (const e of layout.edges) {
    assert.ok(e.path.startsWith('M '), `${label}: edge ${e.from}->${e.to} has valid SVG path`);
    assert.equal(/NaN|Infinity/.test(e.path), false, `${label}: edge ${e.from}->${e.to} has finite coords`);
  }
}

test('parses and lays out real Codex GPT HTTP auth/cache flowchart with styles and Chinese labels', () => {
  const source = `flowchart TD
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
  assert.equal(isFlowchartLanguage('mermaid'), true);
  assert.equal(isFlowchartLanguage('flowchart'), true);
  assert.equal(isFlowchartLanguage('typescript'), false);

  const parsed = parseFlowchart(source, 'mermaid');
  assert.ok(parsed);
  assert.equal(parsed.direction, 'TD');
  assert.equal(parsed.nodes.length, 9);
  assert.equal(parsed.edges.length, 10);
  const nodeA = parsed.nodes.find(n => n.id === 'A')!;
  const nodeB = parsed.nodes.find(n => n.id === 'B')!;
  assert.equal(nodeA.shape, 'stadium');
  assert.equal(nodeA.label, '收到 HTTP 请求');
  assert.equal(nodeA.style.fill, '#dbeafe');
  assert.equal(nodeA.style.stroke, '#2563eb');
  assert.equal(contrastInkForFill(nodeA.style.fill), '#18181b', 'light pastel fill gets dark ink in dark mode too');
  assert.equal(nodeB.shape, 'diamond');
  assert.equal(parsed.edges.find(e => e.from === 'B' && e.to === 'C')?.label, '否');
  assert.equal(parsed.edges.find(e => e.from === 'D' && e.to === 'F')?.label, '未命中');

  const layout = layoutFlowchart(parsed);
  assertValidLayout(layout, 'codex-http-td');
  const posA = layout.nodes.find(n => n.id === 'A')!;
  const posI = layout.nodes.find(n => n.id === 'I')!;
  assert.ok(posA.y < posI.y, 'TD flows downward from A to I');
});

test('parses real Codex LR pipeline with dotted inline edge labels', () => {
  const source = `flowchart LR
    A[输入准备] --> B[N 个 VLM worker]
    B --> Q[有界内存队列]
    Q --> C[M 个 SAM worker]
    C --> D[结果]
    B -.v1.2 结果副本.-> W[独立落盘 worker]
    C -.结果副本.-> W`;
  const parsed = parseFlowchart(source, 'mermaid');
  assert.ok(parsed);
  assert.equal(parsed.direction, 'LR');
  const dotted = parsed.edges.find(e => e.from === 'B' && e.to === 'W');
  assert.equal(dotted?.line, 'dotted');
  assert.equal(dotted?.label, 'v1.2 结果副本');

  const layout = layoutFlowchart(parsed);
  assertValidLayout(layout, 'codex-lr');
  const posA = layout.nodes.find(n => n.id === 'A')!;
  const posD = layout.nodes.find(n => n.id === 'D')!;
  assert.ok(posA.x < posD.x, 'LR flows left-to-right');
});

test('supports all node shapes, quad delimiters on one line, chained edges, & groups, and edge styles', () => {
  const source = `graph TB
    %% comment line
    N1[Rect (with parens)] --> N2(Rounded) --> N3([Stadium])
    N3 ==>|thick| N4[[Subroutine]]
    N4 -- step-1 --> N5[(Database)]
    N5 -.- N6((Circle))
    N6 <--> N7(((Double)))
    N7 --o N8{Diamond}
    N8 --x N9{{Hexagon}}
    N9 --- N10[/Trapezoid\\] --> N11[/Parallelogram/]
    N11 --> N12[\\ParaAlt\\] --> N13[\\TrapAlt/] --> N14>Flag]
    N1 & N2 ==> N14
    N15["Quoted<br/>Line 2"] ~~~ N14`;
  const parsed = parseFlowchart(source, 'mermaid');
  assert.ok(parsed);
  const shapeOf = (id: string) => parsed.nodes.find(n => n.id === id)?.shape;
  assert.equal(shapeOf('N1'), 'rect');
  assert.equal(parsed.nodes.find(n => n.id === 'N1')?.label, 'Rect (with parens)');
  assert.equal(shapeOf('N2'), 'rounded');
  assert.equal(shapeOf('N3'), 'stadium');
  assert.equal(shapeOf('N4'), 'subroutine');
  assert.equal(shapeOf('N5'), 'cylinder');
  assert.equal(shapeOf('N6'), 'circle');
  assert.equal(shapeOf('N7'), 'doubleCircle');
  assert.equal(shapeOf('N8'), 'diamond');
  assert.equal(shapeOf('N9'), 'hexagon');
  assert.equal(shapeOf('N10'), 'trapezoid');
  assert.equal(shapeOf('N11'), 'parallelogram');
  assert.equal(shapeOf('N12'), 'parallelogramAlt');
  assert.equal(shapeOf('N13'), 'trapezoidAlt');
  assert.equal(shapeOf('N14'), 'asymmetric');
  assert.equal(parsed.nodes.find(n => n.id === 'N15')?.label, 'Quoted\nLine 2');
  assert.equal(parsed.edges.find(e => e.from === 'N4' && e.to === 'N5')?.label, 'step-1');
  assert.equal(parsed.edges.find(e => e.from === 'N6' && e.to === 'N7')?.start, 'arrow');
  assert.equal(parsed.edges.find(e => e.from === 'N7' && e.to === 'N8')?.end, 'circle');
  assert.equal(parsed.edges.find(e => e.from === 'N8' && e.to === 'N9')?.end, 'cross');
  assert.equal(parsed.edges.find(e => e.from === 'N15' && e.to === 'N14')?.line, 'invisible');
  assertValidLayout(layoutFlowchart(parsed), 'all-shapes');
});

test('supports subgraphs, classDef/class/inline :::class, cycles, self-loops, and BT/RL directions', () => {
  const source = `---
title: Retry Flow
---
flowchart BT
    subgraph svc [后端服务]
      A[接收请求]:::entry --> B{校验}
      B -->|失败重试| A
      B -->|等待| B
    end
    B -->|通过| C[完成]
    classDef entry fill:#1e3a8a,stroke:#60a5fa
    click A "javascript:alert(1)"
    linkStyle 0 stroke:#ff0000`;
  const parsed = parseFlowchart(source, 'mermaid');
  assert.ok(parsed);
  assert.equal(parsed.subgraphs.length, 1);
  assert.equal(parsed.subgraphs[0].title, '后端服务');
  assert.deepEqual(parsed.subgraphs[0].nodeIds, ['A', 'B']);
  const nodeA = parsed.nodes.find(n => n.id === 'A')!;
  assert.equal(nodeA.style.fill, '#1e3a8a');
  assert.equal(contrastInkForFill(nodeA.style.fill), '#f8fafc', 'dark fill gets light ink');

  const layoutBt = layoutFlowchart(parsed);
  assertValidLayout(layoutBt, 'bt-cycle-subgraph');
  assert.equal(layoutBt.subgraphs.length, 1);
  assert.ok(layoutBt.nodes.find(n => n.id === 'A')!.y > layoutBt.nodes.find(n => n.id === 'C')!.y, 'BT flows upward');

  const parsedRl = parseFlowchart(source.replace('flowchart BT', 'flowchart RL'), 'mermaid')!;
  const layoutRl = layoutFlowchart(parsedRl);
  assertValidLayout(layoutRl, 'rl-cycle-subgraph');
  assert.ok(layoutRl.nodes.find(n => n.id === 'A')!.x > layoutRl.nodes.find(n => n.id === 'C')!.x, 'RL flows right-to-left');
});

test('sanitizes colors and falls back to null on non-flowchart Mermaid or streaming incomplete blocks', () => {
  assert.equal(sanitizeColor('#2563eb'), '#2563eb');
  assert.equal(sanitizeColor('rgb(10, 20, 30)'), 'rgb(10, 20, 30)');
  assert.equal(sanitizeColor('url(javascript:alert(1))'), undefined);
  assert.equal(sanitizeColor('red; background:url(x)'), undefined);

  assert.equal(parseFlowchart('sequenceDiagram\n  Alice->>Bob: hi', 'mermaid'), null);
  assert.equal(parseFlowchart('pie title Pets\n  "Dogs" : 50', 'mermaid'), null);
  assert.equal(parseFlowchart('flowchart TD\n  subgraph incomplete\n    A --> B', 'mermaid'), null);
  assert.equal(parseFlowchart('flowchart TD', 'mermaid'), null);
  // Bare ```flowchart block without explicit header still parses when it has valid edges.
  assert.ok(parseFlowchart('A[开始] --> B[结束]', 'flowchart'));
});
