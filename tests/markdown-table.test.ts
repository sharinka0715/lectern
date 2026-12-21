import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ArtifactMarkdown } from '../src/renderer/ArtifactLinks';

const render = (text: string, html = false) => renderToStaticMarkup(createElement(ArtifactMarkdown, { onOpen: () => {}, text, html }));

test('tables with unescaped pipes inside inline code spans in the header render as tables', () => {
  const md = [
    '| 来源 | 中位 `|Δyaw|` | `|Δyaw| ≥ 30°` | `|Δyaw| ≥ 45°` | `|Δyaw| < 15°` |',
    '|---|---:|---:|---:|---:|',
    '| **DROID 21k 全体**（抽前 2,000 条） | **`23.4°`** | **`40.8%`** | **`25.2%`** | `34.5%` |',
    '| **DROID 21k 细长物体**（pen 1816 / marker 914） | **`26.8°`** | **`47.5%`** | **`30.8%`** | — |',
    '| **本轮 RoboLab `combo5x` 评测**（441 条含合爪） | **`13.3°`** | **`25.2%`** | **`11.8%`** | — |',
  ].join('\n');
  const html = render(md);
  assert.match(html, /<table>/);
  assert.equal((html.match(/<th\b/g) ?? []).length, 5);
  assert.equal((html.match(/<tr\b/g) ?? []).length, 4);
  assert.match(html, /<th style="text-align:right">中位 <code>\|Δyaw\|<\/code><\/th>/);
  assert.match(html, /<th style="text-align:right"><code>\|Δyaw\| ≥ 30°<\/code><\/th>/);
  assert.match(html, /<th style="text-align:right"><code>\|Δyaw\| ≥ 45°<\/code><\/th>/);
  assert.match(html, /<th style="text-align:right"><code>\|Δyaw\| &lt; 15°<\/code><\/th>/);
  assert.match(html, /<td style="text-align:right"><strong><code>23\.4°<\/code><\/strong><\/td>/);
});

test('body rows with unescaped pipes in inline code keep columns aligned without dropping trailing cells', () => {
  const md = [
    '| 参数 | 类型 | 示例 | 说明 |',
    '| --- | --- | --- | --- |',
    "| mode | `'a' | 'b' | null` | `cat a | grep b` | 运行模式 |",
    '| regex | `foo|bar` 和 `p | q` | ``a | `b` | c`` | 多反引号与多段代码 |',
  ].join('\n');
  const html = render(md);
  assert.match(html, /<table>/);
  assert.equal((html.match(/<td\b/g) ?? []).length, 8);
  assert.match(html, /<td><code>&#x27;a&#x27; \| &#x27;b&#x27; \| null<\/code><\/td>/);
  assert.match(html, /<td><code>cat a \| grep b<\/code><\/td>/);
  assert.match(html, /<td>运行模式<\/td>/);
  assert.match(html, /<td><code>foo\|bar<\/code> 和 <code>p \| q<\/code><\/td>/);
  assert.match(html, /<td><code>a \| `b` \| c<\/code><\/td>/);
  assert.match(html, /<td>多反引号与多段代码<\/td>/);
});

test('escaped pipes, backslashes, stray backticks, and strict GFM fallback all behave accurately', () => {
  // Already-escaped pipes in code spans still unescape via mdast-util-gfm-table.
  const escaped = render('| Col | Expr |\n| --- | --- |\n| A | `\\|Δyaw\\|` |');
  assert.match(escaped, /<td><code>\|Δyaw\|<\/code><\/td>/);

  // Backslash right before closing backtick closes the code span (backslash is literal inside code spans).
  const trailingSlash = render('| A | B |\n| --- | --- |\n| `foo\\` | `bar | baz` |');
  assert.match(trailingSlash, /<td><code>foo\\<\/code><\/td><td><code>bar \| baz<\/code><\/td>/);

  // Backslash-escaped backtick outside code span does NOT open a code span, so `|` still splits cells.
  const escapedTick = render('| A | B |\n| --- | --- |\n| \\`x | y` |');
  assert.match(escapedTick, /<td>`x<\/td><td>y`<\/td>/);

  // Single unclosed backtick on a line does not swallow cell dividers.
  const loneTick = render('| A ` | B |\n| --- | --- |\n| 1 ` | 2 |');
  assert.match(loneTick, /<th>A `<\/th><th>B<\/th>/);
  assert.match(loneTick, /<td>1 `<\/td><td>2<\/td>/);

  // Two separate header cells each with a lone unclosed backtick fall back to strict GFM.
  const twoLoneTicks = render('| a ` | b ` |\n| --- | --- |\n| 1 | 2 |');
  assert.match(twoLoneTicks, /<th>a `<\/th><th>b `<\/th>/);
});

test('outer-pipe-less tables, single-column tables, blockquotes, HTML mode, prices, and non-tables stay intact', () => {
  // Without outer pipes.
  const noOuter = render('Col | `|x|`\n---|---\n1 | `a | b`');
  assert.match(noOuter, /<th><code>\|x\|<\/code><\/th>/);
  assert.match(noOuter, /<td><code>a \| b<\/code><\/td>/);

  // Single-column table with pipes inside code.
  const singleCol = render('| `a | b` |\n| --- |\n| `c | d` |');
  assert.match(singleCol, /<th><code>a \| b<\/code><\/th>/);
  assert.match(singleCol, /<td><code>c \| d<\/code><\/td>/);

  // Inside blockquote and with HTML `<br>` enabled.
  const quoted = render('> | 指标 | 说明 |\n> | --- | --- |\n> | `|x|` | 第一行<br>`a | b` |', true);
  assert.match(quoted, /<blockquote>\s*<table>/);
  assert.match(quoted, /<td><code>\|x\|<\/code><\/td><td>第一行<br\/>\s*<code>a \| b<\/code><\/td>/);

  // Price cells with `$` still split normally.
  const prices = render('| 项目 | 原价 | 现价 |\n| --- | --- | --- |\n| 套餐 | $5 | $10 |');
  assert.match(prices, /<td>\$5<\/td><td>\$10<\/td>/);

  // Setext heading with code span containing `|` is NOT misread as a table.
  const setext = render('`a | b`\n---');
  assert.match(setext, /<h2><code>a \| b<\/code><\/h2>/);
  assert.doesNotMatch(setext, /<table>/);

  // Fenced code block right after a table still closes the table cleanly.
  const fenced = render('| A | B |\n| --- | --- |\n| `x | y` | 1 |\n```sh\necho a | b\n```');
  assert.match(fenced, /<\/table>\s*<div class="code-block">/);
});
