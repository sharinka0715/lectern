import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ArtifactMarkdown } from '../src/renderer/ArtifactLinks';

const noop = () => {};
const render = (text: string, html = false) => renderToStaticMarkup(createElement(ArtifactMarkdown, { onOpen: noop, text, html }));
const formulas = (html: string) => (html.match(/class="katex"/g) ?? []).length;
const displays = (html: string) => (html.match(/class="katex-display"/g) ?? []).length;
const texList = (html: string) => [...html.matchAll(/<annotation encoding="application\/x-tex">([\s\S]*?)<\/annotation>/g)].map(m => m[1]);
const visible = (html: string) => html.replace(/<annotation[\s\S]*?<\/annotation>/g, '').replace(/<[^>]+>/g, '');

test('a $$ formula alone in a paragraph is set as a display formula: no emphasis from its _ and *', () => {
  const tex = String.raw`g=\frac1N\sum_i \hat A_i\sum_{t,k}\Big[\underbrace{\nabla_\theta\log\pi_\theta(y^k_{i,t}\mid c^k_{i,t})}_{\text{第一项：实际采到的 token 的 score}}-\underbrace{\mathbb E_{v\sim\mu(\cdot\mid c^k_{i,t})}\nabla_\theta\log\pi_\theta(v\mid c^k_{i,t})}_{\text{第二项：score 在 rollout 策略 }\mu\text{ 下的期望}}\Big]`;
  const html = render(`论文公式 (2) 是：\n\n$$ ${tex} $$\n\n第二项减去的是 **score 函数**。`);
  assert.equal(displays(html), 1);
  assert.equal(formulas(html), 1);
  assert.doesNotMatch(html, /<em>|katex-error/);
  assert.match(html, /<annotation encoding="application\/x-tex">/, 'the TeX source is kept for copying');
  assert.match(html, /<strong>score 函数<\/strong>/);
  // Fenced on their own lines, and inline in a sentence.
  assert.equal(displays(render('$$\na_i + b_i\n$$')), 1);
  const inline = render(String.raw`梯度 $\nabla_\theta \log \pi$ 和 $$x^2$$ 在句中。`);
  assert.equal(formulas(inline), 2);
  assert.equal(displays(inline), 0);
});

test('prices and shell variables stay text: one $ is a formula only as Pandoc reads it', () => {
  for (const text of ['costs $5 and $10 today', 'set $HOME and $PATH', 'price $ 5 $ x', 'from $1.5M to $2M', 'between $3$4 apart'])
    assert.equal(formulas(render(text)), 0, text);
  assert.equal(visible(render('costs $5 and $10 today')), 'costs $5 and $10 today');
  // The text after a $ that is not a formula is read again: its code span, emphasis and a later formula.
  const mixed = render('run $HOME with `cmd --x` and **bold** then $y$ ok');
  assert.match(mixed, /<code>cmd --x<\/code>/);
  assert.match(mixed, /<strong>bold<\/strong>/);
  assert.equal(formulas(mixed), 1);
  assert.equal(formulas(render('cost is $5. Then $x$ too')), 1);
  assert.equal(formulas(render('**cost $5 and $10** here')), 0);
  assert.match(render('a $5 x _b_ c'), /<em>b<\/em>/, 'text read again keeps its _emphasis_');
  assert.match(visible(render('price $ 5 $ x')), /^price \$ 5 \$ x$/);
  assert.match(render('**cost $5 and $10** here'), /<strong>cost \$5 and \$10<\/strong>/);
  // Code keeps its dollars; tildes stay text next to a formula.
  assert.match(render('`$x$` and\n\n```\necho $HOME $x$\n```'), /<code>\$x\$<\/code>[\s\S]*echo \$HOME \$x\$/);
  assert.equal(formulas(render('`$x$`')), 0);
  assert.match(visible(render('range 20~100 and ~3, with $x$')), /range 20~100 and ~3, with/);
  // Shell variables next to quotes, flags, or CJK punctuation (like `$O/path` in dense Chinese notes) must not merge into math.
  const shellProse = [
    '继续查 $O/validation02_{long,collect}.log。已完成 mirror plan。--recipes "$O/dev_grip16/recipes.json" --offset 31100500 --costs "$O/source_costs14.json"。',
    '额外开发 $O/dev_deadline16 目标。\n单线程编译。$O/native_all03 通过。',
    '见 $O/supplement/self_motion.json。完整工具链通过，$O/reverse_report.md。',
    '运行 "$HOME/bin" 和 "$PATH"，路径 path=$a/foo:$b/bar，参数 --a=$O/1 --b=$O/2',
    '见$O/a.json和$O/b.json，价格“$10”与“$20”。',
  ];
  for (const text of shellProse) assert.equal(formulas(render(text)), 0, text);
  // A genuine formula immediately after a shell variable (even without spaces or inside parens) still recovers and renders.
  assert.deepEqual(texList(render('见 $O/a.json，计算$x + 1$。')), ['x + 1']);
  assert.deepEqual(texList(render('见 $O/a.json，计算$s = 1$。')), ['s = 1']);
  assert.deepEqual(texList(render('见 $O/a.json，还有$\\alpha = 1$。')), ['\\alpha = 1']);
  assert.deepEqual(texList(render('Run $O/a.json and ($\\alpha = 1$)')), ['\\alpha = 1']);
  // Genuine math with CJK text, primes, quotes, or English ordinal/plural suffixes still renders.
  assert.equal(formulas(render('当$s_t>\\gamma$时，设$a=1$，$b=2$，导数 $f\'$，引用 "$x+y$"。')), 5);
  assert.equal(formulas(render('The $k$th and $n$th items, plus $x$s and $\\text{第一项：实际，采样} = 1$.')), 4);
  const shellTable = render('| A | B |\n| --- | --- |\n| "$O/a" | "$O/b" |\n| 见$O/a | 见$O/b |');
  assert.equal(formulas(shellTable), 0);
  assert.equal((shellTable.match(/<td>/g) ?? []).length, 4);
});

test('a formula never runs trusted commands, and an invalid one shows its source', () => {
  // Which paths become links needs them checked on disk: artifacts-ui-e2e.mjs (verifyFormulas).
  assert.equal(formulas(render('see $a/b.ts$ and src/x.ts')), 1);
  const href = render(String.raw`$\href{javascript:alert(1)}{x}$ and $$\url{https://example.com}$$`);
  assert.doesNotMatch(href, /href="javascript|href="https:\/\/example\.com"/);
  const broken = render(String.raw`$$\frac{1}{$$`);
  assert.match(broken, /katex-error/);
  assert.match(visible(broken), /\\frac\{1\}\{/);
});

test('Codex LaTeX \\( ... \\) and \\[ ... \\] render inline and display math across prose, lists, blockquotes, and HTML mode', () => {
  // Exact real-world Codex Bridge-PCA reply: tight single-line \[ ... \] with \| norm bars and \( ... \) inline math.
  const bridgePca = [
    '第一步，使用 Bridge-PCA 检测异常。',
    String.raw`提取 VLA 感知与动作模块之间的特征 \(z_t\)，用正常示范数据拟合 PCA 子空间，计算重建残差：`,
    String.raw`\[ s_t=\|(I-VV^\top)(z_t-\mu)\|_2 \]`,
    String.raw`通过成功轨迹中最大残差的分位数确定阈值。当 \(s_t>\gamma\) 时请求专家接管。`,
  ].join('\n');
  const html = render(bridgePca, true);
  assert.equal(formulas(html), 3);
  assert.equal(displays(html), 1);
  assert.doesNotMatch(html, /katex-error/);
  assert.deepEqual(texList(html), ['z_t', String.raw`s_t=\|(I-VV^\top)(z_t-\mu)\|_2`, String.raw`s_t&gt;\gamma`]);

  // Multiline \[ ... \] with \begin{aligned}, \\ linebreaks, \\[4pt] spacing, nested parens, lists, and blockquotes.
  const multi = render(String.raw`速度场：
\[
\begin{aligned}
A&:\ \text{旧计划}\\[4pt]
B&:\ \text{新计划}
\end{aligned}
\]
令 \(r=r(\sigma)\) 且 \(u\sim\mathrm{Uniform}(0,1)\)。`, true);
  assert.equal(formulas(multi), 3);
  assert.equal(displays(multi), 1);
  assert.doesNotMatch(multi, /katex-error/);
  assert.deepEqual(texList(multi).slice(1), [String.raw`r=r(\sigma)`, String.raw`u\sim\mathrm{Uniform}(0,1)`]);

  // Inside list items, blockquotes, inline \[...\], and < / > comparisons in HTML mode.
  assert.equal(displays(render('- 推导：\n  \\[\n  x_1 + x_2 = 1\n  \\]', true)), 1);
  assert.equal(displays(render('> 引用：\n> \\[\n> x_1 + x_2 = 1\n> \\]', true)), 1);
  assert.equal(displays(render(String.raw`行内块公式 \[ x^2 + 1 \] 结束`, true)), 1);
  const cmp = render(String.raw`当 \(a < b\) 且 \(b > c\) 时，见 **https://example.com/a**。`, true);
  assert.equal(formulas(cmp), 2);
  assert.match(cmp, /<strong><a href="https:\/\/example\.com\/a"/);
});

test('tight single-line $$, escaped \\$, standalone environments, table pipes, and malformed delimiters all behave cleanly', () => {
  // Claude / Antigravity tight single-line $$ on its own line (in prose and list items) renders as display math.
  const tight = render('残差：\n$$s_t = \\|(I - VV^\\top)(z_t - \\mu)\\|_2$$\n当 $s_t > \\gamma$ 时。', true);
  assert.equal(formulas(tight), 2);
  assert.equal(displays(tight), 1);
  assert.equal(displays(render('- 公式：\n  $$x_1 + x_2 = 1$$', true)), 1);

  // Escaped \$ inside $...$ stays literal currency; \\$ closes the formula cleanly.
  const esc = render(String.raw`利润 $\text{cost} = \$5 + x$ 与 $a\\$`, true);
  assert.equal(formulas(esc), 2);
  assert.doesNotMatch(esc, /katex-error/);
  assert.deepEqual(texList(esc), [String.raw`\text{cost} = \$5 + x`, String.raw`a\\`]);

  // Standalone KaTeX environments render as display math, while ```latex stays code and ```math renders.
  const env = render('推导：\n\\begin{align}\na &= b + c \\\\\nd &= e + f\n\\end{align}', true);
  assert.equal(displays(env), 1);
  assert.doesNotMatch(env, /katex-error/);
  assert.equal(formulas(render('```latex\n\\usepackage{times}\n```')), 0);
  assert.equal(displays(render('```math\nx^2 + y^2 = z^2\n```')), 1);

  // Pipes inside table-cell formulas stay one cell, while currency & shell-var columns stay separate.
  const mathTable = render('| 公式 | 说明 |\n| --- | --- |\n| $|x| + |y|$ | 绝对值 |\n| \\(|x|\\) | 行内 |\n| \\(\\|x\\|_2\\) | 范数 |', true);
  assert.equal(formulas(mathTable), 3);
  assert.equal((mathTable.match(/<td>/g) ?? []).length, 6);
  const priceTable = render('| A | B |\n| --- | --- |\n| $5 | $10 |\n| $HOME | $PATH |', true);
  assert.equal(formulas(priceTable), 0);
  assert.equal((priceTable.match(/<td>/g) ?? []).length, 4);

  // Escaped \\(, code spans/blocks, and unclosed delimiters never leak or swallow later formulas.
  assert.equal(formulas(render('字面 \\\\(x\\\\) 与 \\\\[y\\\\] 与 `\\(z\\)`\n\n```\n\\[w\\]\n```')), 0);
  const unclosedInline = render(String.raw`说明 \(未闭合 然后 \(z_t\) 结束`);
  assert.equal(formulas(unclosedInline), 1);
  assert.deepEqual(texList(unclosedInline), ['z_t']);
  const unclosedBlock = render('上段\n\\[ 未闭合\n\n下段\n\\[ x^2 \\]');
  assert.equal(displays(unclosedBlock), 1);
  assert.deepEqual(texList(unclosedBlock), ['x^2']);
});
