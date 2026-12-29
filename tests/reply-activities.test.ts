import assert from 'node:assert/strict';
import test from 'node:test';
import type { ToolBlock } from '../src/shared/types';
import { replyMarkdown, replyParts, sameToolBlock, summarizeActivities, toolActivity, type ReplyPart, type ToolActivityCache } from '../src/renderer/reply-activities';

const call = (id: string, name: string, textOffset: number | null | undefined, input = {}, extra: Partial<ToolBlock> = {}): ToolBlock =>
  ({ id, name, input: JSON.stringify(input), textOffset, ...extra });
const delivered = (id: string, textOffset: number, toolsBefore: number) => ({ id, source: 'agent' as const, text: '核对完毕', textOffset, toolsBefore });
const shape = (part: ReplyPart): unknown => part.kind === 'text' ? part.text : part.kind === 'image' ? part.attachment.name : part.kind === 'notice' ? part.notice.id
  : part.kind === 'question' ? `question:${part.tool.id}` : part.kind === 'review' ? `review:${part.tool.id}` : part.kind === 'process' ? { process: part.index, parts: part.parts.map(shape) }
  : part.rows.map(row => row.kind === 'peer' ? row.peer.id : row.tool.id);
const layout = (message: Parameters<typeof replyParts>[0], compact = true, showThinkingAsText = false) => replyParts(message, compact, showThinkingAsText).map(shape);

test('正文两侧分组，同一位置的混合调用与多封投递保持原生顺序', () => {
  const message = { text: '前文𠀀后续', tools: [call('cmd', 'Bash', 0), call('send', 'SendMessage', 4), call('edit', 'Edit', 4), call('read', 'Read', 6)],
    peerMessages: [delivered('p0', 4, 1), delivered('p1', 4, 2), delivered('p2', 4, 2)] };
  assert.deepEqual(layout(message), [['cmd'], '前文𠀀', ['p0', 'send', 'p1', 'p2', 'edit'], '后续', ['read']]);
  assert.deepEqual(layout(message, false), [['cmd'], '前文𠀀', ['p0'], ['send'], ['p1'], ['p2'], ['edit'], '后续', ['read']]);
  assert.deepEqual(layout({ text: '', tools: [], peerMessages: [delivered('only', 0, 0), delivered('next', 0, 0)] }), [['only', 'next']]);
});

test('图片按原生文本位置插入，同一位置上的图片分隔前后的工具和投递', () => {
  const message = { text: '首尾', tools: [call('a', 'Read', 1), call('b', 'Read', 1)],
    peerMessages: [delivered('p', 1, 1), delivered('q', 1, 1)],
    attachments: [{ id: 'i', name: 'reward', image: true as const, textOffset: 1, peersBefore: 1, toolsBefore: 1 }] };
  assert.deepEqual(layout(message), ['首', ['a', 'p'], 'reward', ['q', 'b'], '尾']);
  assert.deepEqual(layout({ text: '一二', tools: [], attachments: [{id:'old', name:'旧图片', image:true}] }), ['一二','旧图片']);
});

test('notices keep their own rows and their order with peer messages and images at one offset', () => {
  const message = { text: '首尾', tools: [call('a', 'Read', 1), call('b', 'Read', 1)],
    taskNotifications: [{ id: 'n1', text: 'First notice', textOffset: 1, toolsBefore: 1 }, { id: 'n2', text: 'Second notice', textOffset: 1, toolsBefore: 1 }],
    peerMessages: [{ ...delivered('p', 1, 1), notificationsBefore: 1 }, { ...delivered('q', 1, 1), notificationsBefore: 2 }],
    attachments: [{ id: 'i', name: 'reply image', image: true as const, textOffset: 1, peersBefore: 1, toolsBefore: 1, notificationsBefore: 1 }] };
  assert.deepEqual(layout(message), ['首', ['a'], 'n1', ['p'], 'reply image', 'n2', ['q', 'b'], '尾']);
  assert.deepEqual(layout(message, false), ['首', ['a'], 'n1', ['p'], 'reply image', 'n2', ['q'], ['b'], '尾']);
  assert.deepEqual(layout({ text: '答复', tools: [], taskNotifications: [{ id: 'old', text: 'Old notice' }] }), ['答复', 'old']);
});

test('缺少调用或没有原生位置时不推断连续性', () => {
  const tools = [call('orphan1', '工具结果', null), call('orphan2', '工具结果', null), call('known', 'Agent', 0), call('legacy', 'Read', undefined)];
  assert.deepEqual(layout({ text: '答复', tools }), [['orphan1'], ['orphan2'], ['known'], '答复', ['legacy']]);
});

test('更新结果和末尾正文不会改变已存在的聚合标识', () => {
  const tools = [call('c', 'Bash', 1), call('e', 'Edit', 1)];
  const before = replyParts({ text: '前', tools }, true);
  const after = replyParts({ text: '前后', tools: [...tools.map(t => ({ ...t, result: 'done' })), call('a', 'Agent', 1)] }, true);
  assert.deepEqual(before.map(p => p.key), after.slice(0, 2).map(p => p.key));
});

test('摘要按类别首次出现排序，文件按输入路径去重，代理查询次数不冒充返回数量', () => {
  const items = [call('r1', 'Read', 0, { file_path: 'src/a.ts' }, { result: 'r' }), call('c', 'Bash', 0, { command: 'cat z' }),
    call('r2', 'Read', 0, { file_path: 'src/a.ts' }, { result: 'r' }), call('r3', 'Read', 0, { file_path: 'tests/a.ts' }, { result: 'r' }),
    call('w', 'Write', 0, { file_path: 'a.ts' }, { result: 'ok' }), call('a', 'Agent', 0), call('l', 'ListAgents', 0),
    call('s', 'SendMessage', 0, { recipient: 'writer' }, { result: 'ok' }), call('x', 'mcp__unknown__Read', 0, {}, { isError: true, result: 'error' })];
  const [part] = replyParts({ text: '', tools: items, peerMessages: [delivered('p', 0, items.length)] }, true);
  assert.ok(part.kind === 'activities');
  const summary = summarizeActivities(part.rows);
  assert.deepEqual(summary.labels, ['读取 2 个文件', '执行 1 条命令', '修改 1 个文件', '调用代理 1 次', '查询代理 1 次', '发送消息 1 次', '1 项其他操作', '收到 1 条消息']);
  assert.equal(summary.pending, 3); assert.equal(summary.failed, 1); assert.equal(summary.changes, undefined);
});

test('只累计成功结果中的原生补丁或单元格前后内容，部分有据时标记已知', () => {
  const edit = (id: string, extra: Partial<ToolBlock>) => toolActivity(call(id, 'Edit', 0, { file_path: 'a', old_string: '', new_string: 'x\ny\nz' }, extra));
  const patch = [{ oldStart: 0, oldLines: 2, newStart: 0, newLines: 3, lines: [' same', '-old', '+new', '+second', '\\ No newline at end of file'] }];
  const known = edit('native', { result: 'done', editPatch: patch });
  const cell = toolActivity(call('notebook', 'NotebookEdit', 0, { notebook_path: 'n.ipynb' }, { result: 'done', cellEdit: { before: 'kept\nold\n', after: 'kept\n' } }));
  const failed = edit('failed', { result: 'denied', isError: true, editPatch: patch });
  const pending = edit('pending', { editPatch: patch });
  const unknown = edit('no-patch', { result: '+14 −6' });
  const summary = summarizeActivities([known, cell, failed, pending, unknown]);
  assert.deepEqual(known.changes, { added: 2, removed: 1 }); assert.deepEqual(cell.changes, { added: 0, removed: 1 });
  for (const row of [failed, pending, unknown]) assert.equal(row.changes, undefined);
  assert.deepEqual(summary.changes, { added: 2, removed: 2 }); assert.equal(summary.partialChanges, true);
  assert.deepEqual(summary.labels, ['修改文件 5 次']); assert.equal(summary.failed, 1); assert.equal(summary.pending, 1);
});

test('输入无法识别仍作为原工具展示，不从文本猜测接收者和文件', () => {
  for (const input of ['{partial', 'true', 'null', '"file.txt"']) {
    const row = toolActivity(call('id', 'Edit', 0, {}, { input, result: 'done' }));
    assert.equal(row.file, undefined); assert.equal(row.tool.input, input);
    assert.deepEqual(summarizeActivities([row]).labels, ['修改文件 1 次']);
  }
  assert.equal(toolActivity(call('x', 'constructor', 0)).category, 'other');
});

test('折叠的思考与相邻操作合成一行，像 Claude Code 的「Thought for Ns」', () => {
  const thought = (id: string, textOffset: number, durationMs?: number) => call(id, 'Thinking', textOffset, {}, { result: '权衡两种改法', thought: durationMs === undefined ? {} : { durationMs } });
  const tools = [thought('t1', 2, 4_200), call('r', 'Read', 2, { file_path: '/w/a.ts' }, { result: 'x' }), thought('t2', 2, 61_000), thought('t3', 4)];
  assert.deepEqual(layout({ text: '前文后文', tools }), ['前文', ['t1', 'r', 't2'], '后文', ['t3']]);
  const [group] = replyParts({ text: '前文后文', tools }, true).filter(part => part.kind === 'activities');
  assert.equal(group.kind === 'activities' && summarizeActivities(group.rows).labels.join('，'), '思考 1 分 5 秒，读取 1 个文件');
  assert.equal(summarizeActivities([toolActivity(tools[3])]).labels[0], '思考', 'no duration recorded');
  assert.equal(toolActivity(tools[0]).subject, '4 秒');
  assert.equal(toolActivity(thought('short', 0, 300)).subject, '1 秒', 'at least one second, as the TUI shows');
  assert.equal(summarizeActivities([toolActivity(tools[0])]).pending, 0, 'a thought is never an operation in progress');
});

test('思考正文在原位置分隔精简工具组，空思考不显示也不分组', () => {
  const thought = (id: string, result: string) => call(id, 'Thinking', 0, {}, { result, thought: { durationMs: 2000 }, cwd: '/example' });
  const command = (id: string) => call(id, 'Bash', 0, { command: 'ls' }, { result: 'ok' });
  const message = { text: '处理完成。', tools: [
    thought('before', '先检查文件。'), command('a'), command('b'),
    thought('middle', '**核对结果**'), thought('next', '继续检查。'), command('c'), command('d'), thought('after', '检查结束。'),
  ] };
  assert.deepEqual(layout(message), [['before', 'a', 'b', 'middle', 'next', 'c', 'd', 'after'], '处理完成。']);
  const groups = (show: boolean) => replyParts(message, true, show)
    .flatMap(part => part.kind === 'activities' ? [summarizeActivities(part.rows).labels] : []);
  assert.deepEqual(groups(false), [['思考 8 秒', '执行 4 条命令']]);
  assert.deepEqual(groups(true), [['执行 2 条命令'], ['执行 2 条命令']]);
  const compact = ['先检查文件。', ['a', 'b'], '**核对结果**', '继续检查。', ['c', 'd'], '检查结束。', '处理完成。'];
  assert.deepEqual(layout(message, true, true), compact);
  const withBlank = { ...message, tools: [...message.tools.slice(0, 2), thought('empty', ' \n '), ...message.tools.slice(2)] };
  assert.deepEqual(layout(withBlank, true, true), compact);
  assert.deepEqual(layout(message, false, true), ['先检查文件。', ['a'], ['b'], '**核对结果**', '继续检查。', ['c'], ['d'], '检查结束。', '处理完成。']);
  const [first] = replyParts(message, true, true);
  assert.deepEqual(first, { kind: 'text', key: 'tool:before', text: '先检查文件。', cwd: '/example', thought: true });
  assert.equal(replyMarkdown(replyParts(message, true, true)), '先检查文件。\n\n**核对结果**\n\n继续检查。\n\n检查结束。\n\n处理完成。');
  assert.equal(replyMarkdown(replyParts(message, true)), message.text);
});

test('正文按写入时的工作目录分段，工具前后的正文各带自己的目录', () => {
  const text = '在根目录 notes.md\n\n进入 sub 后 notes.md\n\n仍在 sub';
  // A directory starts at the separator before its text (where a call between them sits).
  const second = text.indexOf('\n\n进入'), third = text.indexOf('\n\n仍在');
  const cwds = [{ textOffset: 0, cwd: '/w' }, { textOffset: second, cwd: '/w/sub' }];
  const texts = (message: Parameters<typeof replyParts>[0]) => replyParts(message, true).flatMap(part => part.kind === 'text' ? [[part.key, part.text, part.cwd]] : []);
  // Usually a call (the cd) separates them; without one, the text is split where the directory changes.
  assert.deepEqual(texts({ text, tools: [call('cd', 'Bash', second)], cwds }), [
    ['start', text.slice(0, second), '/w'], ['after:tool:cd', text.slice(second), '/w/sub'],
  ]);
  assert.deepEqual(texts({ text, tools: [], cwds }), [['start', text.slice(0, second), '/w'], [`cwd:${second}`, text.slice(second), '/w/sub']]);
  assert.deepEqual(texts({ text, tools: [call('read', 'Read', third)], cwds: [{ textOffset: second, cwd: '/w/sub' }] }), [
    ['start', text.slice(0, second), undefined], [`cwd:${second}`, text.slice(second, third), '/w/sub'], ['after:tool:read', text.slice(third), '/w/sub'],
  ]);
  assert.deepEqual(texts({ text, tools: [] }), [['start', text, undefined]], 'no directories: one part as before');
});

test('an AskUserQuestion the user is done with is a card of its own in the reply; one still waiting stays a row', () => {
  const rejected = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). ";
  const ask = (id: string, textOffset: number, extra: Partial<ToolBlock> = {}) => call(id, 'AskUserQuestion', textOffset, { questions: [{ question: 'Which?', header: 'Pick', options: [] }] }, extra);
  const message = { text: '先问一下。好的。', tools: [call('read', 'Read', 5, {}, { result: 'x' }), ask('ask', 5, { result: 'Your questions have been answered: "Which?"="Tea".' }),
    call('cmd', 'Bash', 5, {}, { result: 'ok' }), ask('waiting', 8)] };
  assert.deepEqual(layout(message), ['先问一下。', ['read'], 'question:ask', ['cmd'], '好的。', ['waiting']]);
  const cancelled = ask('cancel', 0, { isError: true, result: rejected + 'STOP what you are doing and wait for the user to tell you how to proceed.' });
  const failed = ask('failed', 0, { isError: true, result: 'Error: something else' });
  assert.deepEqual(layout({ text: '', tools: [cancelled, failed] }), ['question:cancel', ['failed']], 'cancelled is a card; another error stays a row');
});

test('replyParts ToolActivityCache reuses identical ToolActivity objects across streaming snapshots', () => {
  const cache: ToolActivityCache = { locale: 'zh-CN', entries: new Map() };
  const t1 = call('t1', 'Bash', 0, { command: 'echo 1' }, { result: '1' });
  const t2 = call('t2', 'Read', 0, { file_path: 'a.ts' }, { result: 'ok' });
  const first = replyParts({ text: 'hi', tools: [t1, t2] }, true, false, cache);
  const firstRows = first[0].kind === 'activities' ? first[0].rows : [];
  assert.equal(firstRows.length, 2);

  // Clone tools (as IPC does) and append t3: t1 & t2 reuse cached ToolActivity references!
  const t3 = call('t3', 'Bash', 2, { command: 'echo 3' });
  const next = replyParts({ text: 'hi more', tools: [structuredClone(t1), structuredClone(t2), t3] }, true, false, cache);
  const nextRows = next[0].kind === 'activities' ? next[0].rows : [];
  assert.equal(nextRows[0], firstRows[0], 'unchanged cloned tool keeps ToolActivity object ref');
  assert.equal(nextRows[1], firstRows[1], 'second unchanged cloned tool keeps ToolActivity object ref');
  assert.equal(sameToolBlock(t1, structuredClone(t1)), true);

  // Mutating t2 result recomputes only t2 while keeping t1
  const t2Changed = { ...structuredClone(t2), result: 'updated', isError: true };
  assert.equal(sameToolBlock(t2, t2Changed), false);
  const third = replyParts({ text: 'hi more', tools: [structuredClone(t1), t2Changed, structuredClone(t3)] }, true, false, cache);
  const thirdRows = third[0].kind === 'activities' ? third[0].rows : [];
  assert.equal(thirdRows[0], firstRows[0]);
  assert.notEqual(thirdRows[1], firstRows[1]);
});
