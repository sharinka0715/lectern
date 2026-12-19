import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ArtifactMarkdown } from '../src/renderer/ArtifactLinks';

const render = (text: string) => renderToStaticMarkup(createElement(ArtifactMarkdown, { onOpen: () => {}, text }));

test('CJK-friendly bold and italic parse when punctuation sits inside * or ** next to CJK characters', () => {
  assert.equal(
    render('会议反复强调青年公寓测的是**“泛化 + 动态”**(光照昼夜变、人回来弄乱沙发垫/扔垃圾)。'),
    '<p>会议反复强调青年公寓测的是<strong>“泛化 + 动态”</strong>(光照昼夜变、人回来弄乱沙发垫/扔垃圾)。</p>',
  );
  assert.equal(
    render('测的是**“泛化 + 动态”**的光照。'),
    '<p>测的是<strong>“泛化 + 动态”</strong>的光照。</p>',
  );
  assert.equal(
    render('用了**100%**的精力，这是**(非常重要)**的结论，关于**C++**的说明。'),
    '<p>用了<strong>100%</strong>的精力，这是<strong>(非常重要)</strong>的结论，关于<strong>C++</strong>的说明。</p>',
  );
  assert.equal(
    render('看**《红楼梦》**里的**「核心」**和**（重点）**与**【摘要】**内容。'),
    '<p>看<strong>《红楼梦》</strong>里的<strong>「核心」</strong>和<strong>（重点）</strong>与<strong>【摘要】</strong>内容。</p>',
  );
  // Mixed ASCII acronym + CJK/curly punctuation.
  assert.equal(
    render('测试LLM**“泛化”**能力和**（动态）**AI。'),
    '<p>测试LLM<strong>“泛化”</strong>能力和<strong>（动态）</strong>AI。</p>',
  );
  // Japanese and Korean scripts.
  assert.equal(render('日本語**「重要」**テスト'), '<p>日本語<strong>「重要」</strong>テスト</p>');
  assert.equal(render('한국어**“중요”**테스트'), '<p>한국어<strong>“중요”</strong>테스트</p>');
  // Single * italic, *** bold+italic, nested emphasis, and multiple spans in one sentence.
  assert.equal(render('中文*“斜体”*和***“粗斜”***测试'), '<p>中文<em>“斜体”</em>和<em><strong>“粗斜”</strong></em>测试</p>');
  assert.equal(render('测的是**“含*斜体*”**和**“动态”**。'), '<p>测的是<strong>“含<em>斜体</em>”</strong>和<strong>“动态”</strong>。</p>');
  assert.equal(render('甲、**乙**、**丙**'), '<p>甲、<strong>乙</strong>、<strong>丙</strong></p>');
});

test('CJK-friendly emphasis works across tables, headings, links, code spans, formulas, and reread steps', () => {
  assert.match(render('## 关于**“泛化”**的结论'), /<h2>关于<strong>“泛化”<\/strong>的结论<\/h2>/);
  assert.match(
    render('| 项 | 说明 |\n| --- | --- |\n| 测的是**“泛化”**的 | 用了**100%**的 |'),
    /<td>测的是<strong>“泛化”<\/strong>的<\/td><td>用了<strong>100%<\/strong>的<\/td>/,
  );
  assert.match(
    render('测的是**“含 `cmd --flag` 与 $x+1$ 的”**说明'),
    /<strong>“含 <code>cmd --flag<\/code> 与 <span class="katex">[\s\S]*<\/span> 的”<\/strong>说明/,
  );
  // Survives dollarMath and autolinkEnds rereads.
  assert.match(
    render('费用 $5，测的是**“泛化”**和 **http://a.dev/**。'),
    /费用 \$5，测的是<strong>“泛化”<\/strong>和 <strong><a href="http:\/\/a\.dev\/"/,
  );
  assert.match(
    render('点[**“文档”**说明](https://example.com)继续'),
    /<a href="https:\/\/example\.com"[^>]*><strong>“文档”<\/strong>说明<\/a>继续/,
  );
});

test('strict CommonMark boundaries, underscores, code, escapes, and pure ASCII remain untouched', () => {
  // Spaces directly inside delimiters never open/close.
  assert.equal(render('测的是** “有空格” **的'), '<p>测的是** “有空格” **的</p>');
  // Code spans, fenced blocks, and escaped asterisks stay literal.
  assert.equal(render('`测的是**“代码”**`'), '<p><code>测的是**“代码”**</code></p>');
  assert.equal(render('测的是\\*\\*“转义”\\*\\*'), '<p>测的是**“转义”**</p>');
  // Underscores stay strict CommonMark (no intraword or CJK-punctuation relaxation).
  assert.equal(render('foo_bar_baz 和 测的是_“下划线”_测试'), '<p>foo_bar_baz 和 测的是_“下划线”_测试</p>');
  // Pure ASCII punctuation-adjacent asterisks stay strict CommonMark.
  assert.equal(render('foo*+bar*baz and 2 * 3 * 4'), '<p>foo*+bar*baz and 2 * 3 * 4</p>');
  assert.equal(render('a**(b)**c'), '<p>a**(b)**c</p>');
  assert.equal(render('a**(**b**)**c'), '<p>a**(<strong>b</strong>)**c</p>');
  // Math formulas do not turn * into emphasis.
  assert.doesNotMatch(render('公式 $a * b * c$ 与 $$x**y$$'), /<em>|<strong>/);
});
