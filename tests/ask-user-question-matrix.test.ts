// Comprehensive cross-harness AskUserQuestion edge-case matrix covering Antigravity CLI,
// Claude Code (legacy + 2.1.340+ layouts, hook-backed scrolled screens), Codex CLI (blocking,
// MCP forms, async view), and real tmux literal dispatch for special-character write-in answers.
import test from 'node:test';
import assert from 'node:assert/strict';
import nodeModule from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { agyPermissionScreen, agyScreenStatus, parseAgyScreen, writeInField } from '../src/agy/screen';
import { answerAgyDialog, writeInMatches, writeInSpan, type AgyDialogDriver } from '../src/agy/dialog-keys';
import { spanDigest } from '../src/agy/backend';
import { PermissionInputUnconfirmed } from '../src/backend/native-permission-actions';
import { tmuxLiteral } from '../src/backend/typed-input';
import { parseQuestionScreen } from '../src/core/question-screen';
import { readHookQuestion, type AskedQuestion } from '../src/core/question-hook';
import { performQuestionAction, QuestionInputUnconfirmed, type QuestionDriver } from '../src/backend/native-question-actions';
import { parseCodexScreen } from '../src/codex/screen';
import { codexQuestionScreen, rememberAnswer, rememberQuestions, type CodexQuestionMemo } from '../src/codex/questions';
import { answerCodexQuestion, codexQuestionPasteShown } from '../src/codex/question-keys';
import { hintKey, pasteShown } from '../src/codex/async-answer';
import { LARGE_PASTE } from '../src/codex/send';

const cssHook = nodeModule.registerHooks?.({ load(url, context, next) {
  return url.endsWith('/question-card.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context);
} });
if (!cssHook) nodeModule.register(`data:text/javascript,${encodeURIComponent("export function load(url, context, next) { return url.endsWith('/question-card.css') ? {format:'module',source:'',shortCircuit:true} : next(url,context); }")}`);
const { PermissionCard } = await import('../src/renderer/PermissionCard');
cssHook?.deregister();

const agyRule = '─'.repeat(96);

function agyWrappedQuestionHarness(opts?: {
  initialMode?: 'dialog' | 'field';
  initialTyped?: string;
  scrollTailOnly?: boolean;
  escClosesDirectly?: boolean;
  questionLines?: string[];
  questions?: number;
}) {
  const qLines = opts?.questionLines ?? [
    'Question 1/3: 目前含 RoboDojo 数据的 plan 插值 ckpt 有以下候选 (h40_oracle_plan 仅含 LIBERO+RoboTwin 无',
    'RoboDojo)，选用哪一个？',
  ];
  const options = [
    '(Recommended) h20_tasksplit_res_plan_compact_act_nonext (step 30k, 已就绪)',
    'h20_tasksplit_res_plan_compact_act (step 30k, 已就绪)',
    '两个都测 (nonext 和 act 各跑一遍 last 2x)',
    '等 PPU 排队中的 mix12 训完再测',
    'Write-in...',
  ];
  const total = opts?.questions ?? 3;
  const state = {
    focus: opts?.initialMode === 'field' ? 4 : 0,
    qIndex: 1,
    mode: (opts?.initialMode ?? 'dialog') as 'dialog' | 'field' | 'closed',
    typed: opts?.initialTyped ?? '',
    keys: [] as string[],
  };
  const render = () => {
    const header = ['', 'Question', agyRule];
    if (state.mode === 'closed') return ['', agyRule, '>', agyRule, '? for shortcuts', ''].join('\n');
    const qBlock = state.qIndex === 1 ? qLines : [`Question ${state.qIndex}/${total}: 在线评测时如何传 PLAN？`];
    const rows = options.map((label, i) => `${i === state.focus ? '>' : ' '} ${i + 1}. ${label}`);
    let fieldRows: string[] = [];
    if (state.mode === 'field') {
      const shown = opts?.scrollTailOnly && state.typed.length > 60
        ? [state.typed.slice(-60, -40), state.typed.slice(-40, -20), state.typed.slice(-20)]
        : state.typed ? state.typed.match(/.{1,36}/gu) ?? [state.typed] : [];
      fieldRows = ['', '  Your answer:', ...(shown.length ? shown.map(l => `  ${l}`) : ['  ']), '', '  enter Submit · esc Back'];
    } else {
      fieldRows = ['', '  ↑/↓ Navigate · enter Select · esc Skip'];
    }
    return [...header, ...qBlock, '', ...rows, ...fieldRows, 'esc to cancel                    Gemini Neon', ''].join('\n');
  };
  const driver: AgyDialogDriver = {
    observe: async () => render(),
    capture: async () => render(),
    key: async (frame, span, send) => {
      if (spanDigest(frame, span) !== spanDigest(render(), span)) throw new Error('unexpected guard mismatch');
      if ('text' in send) {
        state.keys.push(`text:${send.text}`);
        state.typed += send.text;
      } else {
        for (const k of send.keys) {
          state.keys.push(k);
          if (k === 'Escape') {
            if (state.mode === 'field' && !opts?.escClosesDirectly) { state.mode = 'dialog'; state.typed = ''; }
            else state.mode = 'closed';
          } else if (state.mode === 'dialog' && k === 'Down') {
            state.focus = Math.min(options.length - 1, state.focus + 1);
          } else if (state.mode === 'dialog' && k === 'Up') {
            state.focus = Math.max(0, state.focus - 1);
          } else if (k === 'Enter') {
            if (state.mode === 'dialog' && state.focus === 4) state.mode = 'field';
            else if (state.qIndex < total) { state.qIndex++; state.focus = 0; state.mode = 'dialog'; state.typed = ''; }
            else state.mode = 'closed';
          }
        }
      }
      return render();
    },
  };
  const card = () => agyPermissionScreen(parseAgyScreen(render()).dialog!);
  return { state, render, driver, card };
}

test('agy: wrapped multi-line question write-in submits Chinese, symbols, and leading-dash answers cleanly', async () => {
  const h = agyWrappedQuestionHarness();
  const initialDialog = parseAgyScreen(h.render()).dialog!;
  assert.equal(initialDialog.kind, 'question');
  assert.equal(initialDialog.question,
    'Question 1/3: 目前含 RoboDojo 数据的 plan 插值 ckpt 有以下候选 (h40_oracle_plan 仅含 LIBERO+RoboTwin 无 RoboDojo)，选用哪一个？');

  // Leading-dash + Chinese + semicolon answer advances from Q1/3 to Q2/3 (closed: false).
  const res = await answerAgyDialog(h.driver, h.card(), { kind: 'write', number: 5, text: '- 先跑 nonext；再补 mix12;' });
  assert.equal(res.closed, false);
  assert.equal(h.state.qIndex, 2);
  assert.deepEqual(h.state.keys, ['Down', 'Down', 'Down', 'Down', 'Enter', 'text:- 先跑 nonext；再补 mix12;', 'Enter']);
});

test('agy: already-open "Your answer:" screen stays recognized as waiting dialog and recovers for write/choose/cancel', async () => {
  // 1. Open and empty: parseAgyScreen still reads the dialog (status stays waiting, not idle!).
  const openEmpty = agyWrappedQuestionHarness({ initialMode: 'field', initialTyped: '' });
  const parsed = parseAgyScreen(openEmpty.render());
  assert.ok(parsed.dialog, 'open write-in dialog must stay recognized');
  assert.equal(parsed.dialog!.writeInOpen, true);
  assert.equal(parsed.dialog!.writeInText, '');
  assert.equal(agyScreenStatus(parsed), 'waiting');
  assert.ok(writeInSpan(openEmpty.render(), parsed.dialog!.question));
  assert.equal(writeInField(openEmpty.render()), '');

  // Submitting write-in when Your answer: is already open & empty types directly without re-pressing Down/Enter.
  const res1 = await answerAgyDialog(openEmpty.driver, openEmpty.card(), { kind: 'write', number: 5, text: '直接用 nonext' });
  assert.equal(res1.closed, false);
  assert.deepEqual(openEmpty.state.keys, ['text:直接用 nonext', 'Enter']);

  // 2. Open with leftover draft text: Esc clears & exits back to options, then re-opens clean and submits.
  const openDirty = agyWrappedQuestionHarness({ initialMode: 'field', initialTyped: '半截残留草稿' });
  assert.equal(parseAgyScreen(openDirty.render()).dialog!.writeInText, '半截残留草稿');
  await answerAgyDialog(openDirty.driver, openDirty.card(), { kind: 'write', number: 5, text: '全新答案' });
  assert.deepEqual(openDirty.state.keys, ['Escape', 'Enter', 'text:全新答案', 'Enter']);

  // 3. Open write-in, user switches to normal option #2: Esc back to options, arrow up to #2, Enter.
  const switchOpt = agyWrappedQuestionHarness({ initialMode: 'field', initialTyped: '' });
  const res3 = await answerAgyDialog(switchOpt.driver, switchOpt.card(), { kind: 'choose', number: 2 });
  assert.equal(res3.closed, false);
  assert.equal(res3.choice, 'h20_tasksplit_res_plan_compact_act (step 30k, 已就绪)');
  assert.deepEqual(switchOpt.state.keys, ['Escape', 'Up', 'Up', 'Up', 'Enter']);

  // 4. Open write-in, user cancels: Esc exits field, second Esc skips the question.
  const cancelTwo = agyWrappedQuestionHarness({ initialMode: 'field', initialTyped: 'draft', questions: 1 });
  const res4 = await answerAgyDialog(cancelTwo.driver, cancelTwo.card(), { kind: 'cancel' });
  assert.equal(res4.closed, true);
  assert.deepEqual(cancelTwo.state.keys, ['Escape', 'Escape']);

  // 5. Open write-in where a single Esc closes directly (older behavior): still resolves closed without extra keys.
  const cancelOne = agyWrappedQuestionHarness({ initialMode: 'field', escClosesDirectly: true, questions: 1 });
  const res5 = await answerAgyDialog(cancelOne.driver, cancelOne.card(), { kind: 'cancel' });
  assert.equal(res5.closed, true);
  assert.deepEqual(cancelOne.state.keys, ['Escape']);
});

test('agy: long write-in exceeding 3-row EditArea height passes scrolled-tail confirmation', async () => {
  const longAnswer = '这是一段超过三行视口高度的超长自定义回答，用来验证 Antigravity 1.6.1 固定 3 行 EditArea 在纵向滚动把开头几行顶出屏幕后，仍能正确确认落地并自动按回车提交。'.repeat(2);
  assert.equal(writeInMatches('开头被顶掉\n仍能正确确认落地\n并自动按回车提交。', longAnswer), false);
  assert.equal(writeInMatches(`${longAnswer.slice(-60, -40)}\n${longAnswer.slice(-40, -20)}\n${longAnswer.slice(-20)}`, longAnswer), true);

  const scrolled = agyWrappedQuestionHarness({ scrollTailOnly: true, questions: 1 });
  const res = await answerAgyDialog(scrolled.driver, scrolled.card(), { kind: 'write', number: 5, text: longAnswer });
  assert.equal(res.closed, true);
  assert.equal(scrolled.state.keys.at(-1), 'Enter');

  // Unconfirmed write-in (text never echoes): throws PermissionInputUnconfirmed and never sends final Enter.
  const deaf = agyWrappedQuestionHarness({ initialMode: 'field', questions: 1 });
  const deafDriver: AgyDialogDriver = {
    ...deaf.driver,
    key: async (frame, span, send) => {
      if ('text' in send) { deaf.state.keys.push(`text:${send.text}`); return deaf.render(); }
      return deaf.driver.key(frame, span, send);
    },
  };
  await assert.rejects(answerAgyDialog(deafDriver, deaf.card(), { kind: 'write', number: 5, text: 'hello' }, 150), PermissionInputUnconfirmed);
  assert.deepEqual(deaf.state.keys, ['text:hello'], 'must not press Enter when echo is unconfirmed');
});

test('agy: real tmux send-keys -l -- delivers leading-dash, trailing-semicolon, and UTF-8 Chinese cleanly', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lectern-wi-matrix-'));
  const sock = path.join(dir, 'tmux.sock');
  try {
    execFileSync('tmux', ['-u', '-S', sock, 'new-session', '-d', '-s', 's', '-x', '100', '-y', '12', 'cat']);
    const sample = '- --flag 中文测试；末尾分号;';
    execFileSync('tmux', ['-u', '-S', sock, 'send-keys', '-l', '-t', 's:0.0', '--', tmuxLiteral(sample)]);
    let captured = '';
    for (let i = 0; i < 20; i++) {
      captured = execFileSync('tmux', ['-u', '-S', sock, 'capture-pane', '-p', '-t', 's:0.0'], { encoding: 'utf8' });
      if (captured.includes(sample)) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
    assert.ok(captured.includes(sample), `expected tmux capture to contain ${JSON.stringify(sample)}, got ${JSON.stringify(captured)}`);
  } finally {
    try { execFileSync('tmux', ['-S', sock, 'kill-server'], { stdio: 'ignore' }); } catch { /* ignore */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('claude code: 2.1.340+ review parses wrapped multi-line answers, all-unanswered reviews, and scrolled hook reviews', () => {
  const rule = '─'.repeat(80);
  // 1. Wrapped multi-line answer in 2.1.340+ review page.
  const wrappedReview = [
    rule,
    '  Ask  模型 ✔   策略 ✔   Submit',
    '',
    '  模型:  h20_tasksplit_res_plan_compact_act_nonext',
    '         继续说明这是折到第二行的中文长答案',
    '         和第三行补充',
    '  策略:  全部评测',
    '',
    '  ❯ 1. Submit answers',
    '    2. Cancel',
    '',
    '  ↑/↓ to navigate · Enter to select · Esc to cancel',
  ].join('\n');
  const parsed = parseQuestionScreen(wrappedReview, { pendingToolUse: true });
  assert.ok(parsed, '2.1.340+ review with wrapped answer must parse');
  assert.equal(parsed!.kind, 'review');
  assert.deepEqual(parsed!.review, [
    { question: '模型', answer: 'h20_tasksplit_res_plan_compact_act_nonext 继续说明这是折到第二行的中文长答案和第三行补充' },
    { question: '策略', answer: '全部评测' },
  ]);

  // 2. All-unanswered review page in 2.1.340+ layout.
  const emptyReview = [
    rule,
    '  Ask  模型   策略   Submit',
    '',
    '  ⚠ Some questions are unanswered',
    '  模型:  Not answered',
    '  策略:  Not answered',
    '',
    '  ❯ 1. Submit answers',
    '    2. Cancel',
    '',
    '  ↑/↓ to navigate · Enter to select · Esc to cancel',
  ].join('\n');
  const parsedEmpty = parseQuestionScreen(emptyReview, { pendingToolUse: true });
  assert.ok(parsedEmpty, 'all-unanswered 2.1.340+ review must parse');
  assert.equal(parsedEmpty!.kind, 'review');
  assert.deepEqual(parsedEmpty!.review, []);

  // 3. Scrolled 2.1.340+ review page (top tabs scrolled off-screen) recovered via PreToolUse hook.
  const asked: AskedQuestion[] = [
    { header: '模型', question: '选用哪一个模型权重？', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] },
    { header: '策略', question: '采用什么评测策略？', multiSelect: false, options: [{ label: '全量' }, { label: '冒烟' }] },
  ];
  const scrolledReview = [
    '  模型:  自定义长回答折行',
    '         第二行内容',
    '  策略:  Not answered',
    '',
    '  ❯ 1. Submit answers',
    '    2. Cancel',
    '',
    '  ↑ 4 more lines',
    '  ↑/↓ to navigate · Enter to select · Esc to cancel',
  ].join('\n');
  const hookRecovered = readHookQuestion(scrolledReview, asked);
  assert.ok(hookRecovered, 'scrolled 2.1.340+ review must recover via hook');
  assert.equal(hookRecovered!.kind, 'review');
  assert.deepEqual(hookRecovered!.tabs, [{ label: '模型', answered: true }, { label: '策略', answered: false }]);
  assert.deepEqual(hookRecovered!.review, [{ question: '选用哪一个模型权重？', answer: '自定义长回答折行第二行内容' }]);
});

test('claude code: wrapped CJK notes in preview chooser join without stray spaces and confirm in performQuestionAction', async () => {
  const rule = '─'.repeat(80);
  const makePreview = (noteLines: string[], editing = true) => [
    rule,
    '☐ 方案',
    '',
    '选择实现方案？',
    '',
    '❯ 1. 方案A              ┌──────────────┐',
    '  2. 方案B              │ preview body │',
    '                        └──────────────┘',
    `                        Notes: ${noteLines[0]}`,
    ...noteLines.slice(1).map(l => `                        ${l}`),
    rule,
    '  Chat about this',
    editing ? 'Enter to select · ctrl+g to edit in vim · n to add notes · Esc to cancel'
      : 'Enter to select · ↑/↓ to navigate · n to add notes · Esc to cancel',
  ].join('\n');

  const wrappedNotes = makePreview(['优先兼容中文折行备注', '不要多插半角空格']);
  const parsed = parseQuestionScreen(wrappedNotes, { pendingToolUse: true });
  assert.ok(parsed);
  assert.equal(parsed!.input?.value, '优先兼容中文折行备注不要多插半角空格');

  // performQuestionAction text confirmation succeeds even when terminal wrap produces a whitespace boundary difference.
  let currentViewport = makePreview(['Add notes on this design…'], true);
  const initial = parseQuestionScreen(currentViewport, { pendingToolUse: true })!;
  const wanted = '优先兼容中文折行备注 不要多插半角空格';
  const driver: QuestionDriver = {
    frame: async () => ({ paneId: '%1', panePid: 100, viewport: currentViewport, nativeStatus: 'waiting', nativeWaitingFor: 'input needed' }),
    questionKey: async () => undefined,
    pasteQuestion: async () => {
      currentViewport = makePreview(['优先兼容中文折行备注', '不要多插半角空格'], true);
      return { paneId: '%1', panePid: 100, viewport: currentViewport, nativeStatus: 'waiting', nativeWaitingFor: 'input needed' };
    },
  };
  await performQuestionAction(driver, '%1', 100, initial, { kind: 'text', text: wanted }, () => {});
});

test('codex: long >24-row wrapped CJK questions, tall unruled inputs, and folded/scrolled pastes', async () => {
  // 1. Long 30-row Chinese question (previously lost because TITLE_ROWS was 24) joins CJK lines cleanly.
  const longBody = Array.from({ length: 28 }, (_, i) => `  第${i + 1}行详细上下文描述内容较长折行到下一行`);
  const longScreen = [
    '',
    '  Question 1/2 (2 unanswered)',
    ...longBody,
    '',
    '› 1. 方案一  推荐做法',
    '  2. 方案二  备选做法',
    '  3. None of the above',
    '',
    '  enter submit · tab add notes · ←/→ to navigate questions · esc interrupt',
    '',
  ].join('\n');
  const parsed = parseCodexScreen(longScreen).dialog;
  assert.ok(parsed, 'question taller than 24 rows must still parse');
  assert.equal(parsed!.kind, 'question');
  assert.ok(!parsed!.question!.text.includes('行 第'), 'CJK wrapped lines must not insert stray spaces');

  // 2. Unruled notes field wrapping to 8 lines (> previous 6-line cap) still parses cleanly.
  const longNotes = [
    '',
    '  Question 1/2 (2 unanswered)',
    '  请选择方案？',
    '',
    '› 1. 方案一',
    '  2. None of the above',
    '',
    '  › 第一行很长的备注',
    '    第二行',
    '    第三行',
    '    第四行',
    '    第五行',
    '    第六行',
    '    第七行',
    '    第八行结尾',
    '',
    '  enter submit · esc cancel',
    '',
  ].join('\n');
  const parsedNotes = parseCodexScreen(longNotes).dialog;
  assert.ok(parsedNotes?.input, '8-line unruled notes field must parse');
  assert.match(parsedNotes!.input!.text, /第八行结尾$/);

  // 3. codexQuestionPasteShown accepts exact, LARGE_PASTE folded placeholder, and scrolled tail.
  const huge = 'x'.repeat(LARGE_PASTE + 25);
  assert.equal(codexQuestionPasteShown(`[Pasted Content ${LARGE_PASTE + 25} chars]`, huge), true);
  assert.equal(codexQuestionPasteShown(`[Pasted Content ${LARGE_PASTE + 25} chars] #2`, huge), true);
  assert.equal(codexQuestionPasteShown(`[Pasted Content ${LARGE_PASTE + 10} chars]`, huge), false);
  const tallText = '第一段内容第二段内容第三段内容第四段内容末尾关键内容';
  assert.equal(codexQuestionPasteShown('第三段内容\n第四段内容\n末尾关键内容', tallText), true);
  assert.equal(codexQuestionPasteShown('不匹配内容\n末尾错误', tallText), false);

  // End-to-end answerCodexQuestion with LARGE_PASTE folded echo.
  const rule = `  ${'─'.repeat(80)}`;
  const openField = [
    '', '  Question 1/1 (1 unanswered)', '  请输入长说明', '',
    '› 1. None of the above', '', rule, '  › Add notes', rule, '',
    '  enter submit · esc cancel', '',
  ].join('\n');
  const foldedField = openField.replace('  › Add notes', `  › [Pasted Content ${huge.length} chars]`);
  const memos = new Map([['%1', rememberQuestions(undefined, parseCodexScreen(openField).dialog)!]]);
  let cur = openField;
  await answerCodexQuestion({
    observe: async () => cur,
    capture: async () => cur,
    key: async () => { throw new Error('unexpected key'); },
    paste: async (_f, _s, text) => { assert.equal(text, huge); cur = foldedField; return cur; },
    memo: () => memos.get('%1'),
    remember: (idx, val) => rememberAnswer(memos, '%1', idx, val),
  }, codexQuestionScreen(parseCodexScreen(openField).dialog!, memos.get('%1'))!, { kind: 'text', text: huge }, 300);

  // 4. Async question helper sanity: macOS + Linux modifier hints and large paste folding.
  assert.equal(hintKey(['⇧← next question', '⌃] skip'], 'next question'), 'S-Left');
  assert.equal(hintKey(['shift+← next question', '^] skip'], 'skip'), 'C-]');
  assert.equal(pasteShown({
    title: 'Q', options: [], hints: [], span: { top: 0, bottom: 2 },
    field: { text: `[Pasted Content ${huge.length} chars]`, placeholder: false },
  }, huge), true);
});

test('renderer PermissionCard: renders write-in hint, resets write-in draft on question change, and guards IME Enter', () => {
  const html = renderToStaticMarkup(createElement(PermissionCard, {
    permission: {
      kind: 'native-dialog',
      title: 'Question',
      subtitle: [],
      content: [],
      question: 'Question 1/3: 选用哪一个？',
      options: [
        { number: 1, label: 'Option A', focused: true },
        { number: 2, label: 'Write-in...', focused: false, writeIn: true },
      ],
      footer: '↑/↓ Navigate · enter Select · esc Skip',
      escape: 'cancel',
      token: 'tok-1',
      cardId: 'card-1',
    },
    busy: false,
    onAction: async () => {},
    onViewTerminal: () => {},
  }));
  assert.match(html, /Write-in\.\.\./);
  assert.match(html, /data-permission-option="2"/);
  const src = readFileSync(new URL('../src/renderer/PermissionCard.tsx', import.meta.url), 'utf8');
  assert.match(src, /useEffect\(\(\) => \{ setWriting\(undefined\); \}, \[p\.cardId, p\.question\]\)/);
  assert.match(src, /imeOwnsKey\(event\.nativeEvent, composing\.current\)/);
});
