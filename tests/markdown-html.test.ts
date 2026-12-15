import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ArtifactMarkdown } from '../src/renderer/ArtifactLinks';
import { decodeEntities, htmlTokens } from '../src/renderer/markdown-html';

const render = (text: string, html = true) => renderToStaticMarkup(createElement(ArtifactMarkdown, { onOpen: () => {}, text, html }));

test('<br> in a table cell and in prose is a line break', () => {
  const table = render('| 项目 | 说明 |\n| --- | --- |\n| A | 第一行<br>第二行<br/>第三行<br />第四行 |\n');
  assert.match(table, /<td>第一行<br\/>\s*第二行<br\/>\s*第三行<br\/>\s*第四行<\/td>/);
  assert.doesNotMatch(table, /&lt;br/);
  assert.match(render('上一行<br>下一行'), /<p>上一行<br\/>\s*下一行<\/p>/);
  assert.match(render('<BR>大写'), /<br\/>\s*大写/, 'tag names in any case');
  assert.match(render('| A<br>', false), /&lt;br&gt;/, 'Claude Code replies are shown as written');
});

test('inline tags become their elements; Markdown inside them still applies', () => {
  assert.match(render('<b>粗</b> <i>斜</i> <strong>强</strong> <em>重</em>'), /<strong>粗<\/strong> <em>斜<\/em> <strong>强<\/strong> <em>重<\/em>/);
  assert.match(render('H<sub>2</sub>O 与 x<sup>2</sup>，按 <kbd>Ctrl</kbd>+<kbd>C</kbd>'), /H<sub>2<\/sub>O 与 x<sup>2<\/sup>，按 <kbd>Ctrl<\/kbd>\+<kbd>C<\/kbd>/);
  assert.match(render('<u>下划线</u>、<s>删掉</s>、<mark>标记</mark>'), /<u>下划线<\/u>、<del>删掉<\/del>、<mark>标记<\/mark>/);
  assert.match(render('<code>a &lt; b</code>'), /<code>a &lt; b<\/code>/);
  assert.match(render('<b>**加粗**里面</b>'), /<strong><strong>加粗<\/strong>里面<\/strong>/);
  assert.match(render('<span style="color:red">纯文字</span>'), /<p>纯文字<\/p>/, 'a span leaves its text, without its style');
});

test('a tag that never closes, an unknown one, and generics stay as written', () => {
  assert.match(render('返回 Vec<String> 和 Option<T>'), /Vec&lt;String&gt; 和 Option&lt;T&gt;/);
  assert.match(render('只有开头 <b>没有结尾'), /只有开头 &lt;b&gt;没有结尾/);
  assert.match(render('只有结尾</b> 的标签'), /只有结尾&lt;\/b&gt; 的标签/);
  assert.match(render('<script>alert(1)</script>'), /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(render('<b onclick="x()">点</b>'), /onclick/, 'attributes are dropped');
  assert.match(render('`<br>` 是换行标签'), /<code>&lt;br&gt;<\/code> 是换行标签/, 'code keeps its tags');
  assert.match(render('```html\n<b>x</b><br>\n```'), /&lt;b&gt;x&lt;\/b&gt;&lt;br&gt;/);
});

test('blocks: <details> around Markdown, HTML tables, paragraphs, comments', () => {
  const details = render('<details>\n<summary>展开看日志</summary>\n\n**结果**：通过\n\n</details>');
  assert.match(details, /<details><summary>展开看日志<\/summary>\s*<p><strong>结果<\/strong>：通过<\/p>\s*<\/details>/);
  const table = render('<table>\n<tr><th colspan="2" style="x">标题</th></tr>\n<tr><td>a<br>b</td><td>c</td></tr>\n</table>');
  assert.match(table, /<table><tbody><tr><th colSpan="2">标题<\/th><\/tr>\s*<tr><td>a<br\/>\s*b<\/td><td>c<\/td><\/tr><\/tbody><\/table>/i);
  assert.doesNotMatch(table, /style/);
  assert.match(render('<p align="center">居中<br>两行</p>'), /<p align="center">居中<br\/>\s*两行<\/p>/);
  assert.equal(render('前文\n\n<!-- GOAL_COMPLETE -->\n\n后文').includes('GOAL_COMPLETE'), false, 'comments are hidden');
  assert.match(render('<div>\n\n- 一\n- 二\n\n</div>'), /<div>\s*<ul>\s*<li>一<\/li>\s*<li>二<\/li>\s*<\/ul>\s*<\/div>/);
  assert.match(render('<p>\n\n段落\n\n</p>'), /<div>\s*<p>段落<\/p>\s*<\/div>/, 'a paragraph around blocks is a box');
  assert.match(render('分隔<hr>之后'), /分隔<hr\/>之后/);
});

test('links and images keep only their address and description', () => {
  const link = render('<a href="https://example.com/x" target="_self" onclick="y()">例子</a>');
  assert.match(link, /<a href="https:\/\/example\.com\/x" target="_blank" rel="noreferrer noopener">例子<\/a>/);
  assert.doesNotMatch(render('<a href="javascript:alert(1)">坏</a>'), /javascript/);
  assert.match(render('<a>无地址</a>'), /<p>无地址<\/p>/);
  const image = render('<img src="https://example.com/a.png" alt="示意图" width="300">');
  assert.match(image, /示意图/);
  assert.doesNotMatch(image, /width|<img/, 'a remote image is not loaded: its description stands in');
});

test("a README's alignment stays; a picture linked to itself is only the picture", () => {
  assert.match(render('<p align="center">居中</p>'), /<p align="center">居中<\/p>/);
  assert.match(render('<div align="RIGHT">\n\n右\n\n</div>'), /<div align="right">/);
  assert.match(render('<center>旧写法</center>'), /<div align="center">旧写法<\/div>/);
  assert.match(render('<table><tr><td align="right">1</td><th align="center">h</th></tr></table>'), /<td style="text-align:right">1<\/td><th style="text-align:center">h<\/th>/);
  assert.doesNotMatch(render('<p align="javascript:x" style="x">p</p>'), /align|style/, 'only the four alignments, no style');
  const images = (text: string) => renderToStaticMarkup(createElement(ArtifactMarkdown, { onOpen: () => {}, text, html: true, inlineImages: true }));
  const self = images('| a |\n| :---: |\n| [<img src="图/甲.png" width="152" alt="甲">](图/甲.png)<br>名字 |');
  assert.doesNotMatch(self, /<a |data-file-path|lucide-image/, 'no link label beside the picture');
  assert.match(self, /<span>甲<\/span><br\/>\s*名字/, 'the picture (its description, with no folder to read it from), then the text');
  assert.match(images('[<img src="a.png" alt="缩略">](b.png)'), /<span>缩略<\/span><span><svg[^]*lucide-image[^]*缩略<\/span>/, 'a picture linking elsewhere keeps its link');
});

test('tokens and character references', () => {
  assert.deepEqual(htmlTokens('a<br/>b<!-- c --><td colspan=2 open>').map(token => token.kind), ['text', 'void', 'text', 'comment', 'open']);
  const [, , , , cell] = htmlTokens('a<br/>b<!-- c --><td colspan=2 open>');
  assert.deepEqual(cell, { kind: 'open', name: 'td', attributes: { colspan: '2', open: true }, raw: '<td colspan=2 open>' });
  assert.equal(decodeEntities('a &amp; b &lt;c&gt; &#20013;&#x6587; &nbsp;&bogus; &#0;'), 'a & b <c> 中文  &bogus; &#0;');
});
