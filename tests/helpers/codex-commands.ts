// The harness of the real Codex CLI tests of its commands and turn operations (codex-commands-backend.test.ts and its
// 250 ms latency run): CodexBackend on a sandbox's private tmux server, the fake's plans, a display it feeds.
import { readFileSync } from 'node:fs';
import { Transport, quoteShell as q } from '../../src/backend/transport';
import { CodexBackend } from '../../src/codex/backend';
import { codexRead } from '../../src/codex/adapter';
import { MessageDisplay } from '../../src/core/message-display';
import type { ReadResult } from '../../src/backend';
import type { Workspace } from '../../src/shared/types';
import { call } from '../../scripts/codex-matrix/fake-codex.mjs';
import { codexWorld, skipWithoutCodex, until } from './codex-sandbox';

/** The fake's plans: a held reply (released by the test), a goal the model completes, a side answer, a review. */
export const commandPlans = {
  hold: [{ gate: 'hold', chunks: [{ text: 'Holding the reply.\n' }, { text: 'Released.\n' }] }],
  hold2: [{ gate: 'hold2', chunks: [{ text: 'Holding again.\n' }, { text: 'Released again.\n' }] }],
  tool: [{ text: 'Running it.', phase: 'commentary' as const, calls: [call.shell('sleep 3; echo tool-done')] }, { text: 'The tool is done.' }],
  gp: [{ calls: [call.fn('update_goal', { status: 'complete' }, 'goals')], usage: { input: 6000, output: 20 } }, { text: 'Goal done.' }],
  gp2: [{ calls: [call.fn('update_goal', { status: 'complete' }, 'goals')], usage: { input: 6000, output: 20 } }, { text: 'Long goal done.' }],
  side: [{ text: 'side answer line 1\nside answer line 2\nside answer line 3' }],
  rv: [{ text: JSON.stringify({ findings: [{ title: '[P2] Missing newline', body: 'hello.txt has no trailing newline.', confidence_score: 0.7, priority: 2,
    code_location: { absolute_file_path: '/home/user/project/hello.txt', line_range: { start: 2, end: 2 } } }],
    overall_correctness: 'patch is incorrect', overall_explanation: 'One small issue.', overall_confidence_score: 0.6 }) }],
  ctx: [{ text: 'A reply with context.', usage: { input: 50000, output: 300 } }],
};

/** The backend with the world's private tmux server, a workspace for the sandbox's trusted folder, a display it feeds. */
export function harness(world: Awaited<ReturnType<typeof codexWorld>>, transport: Transport, label: string, delayMs = 0) {
  const memory = new Map<string, string>();
  if (delayMs) { const run = transport.run.bind(transport); transport.run = async (...args) => { await new Promise(resolve => setTimeout(resolve, delayMs)); return run(...args); }; }
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', label, ...args].map(q).join(' '), world.sandbox.binary, undefined,
    { codexConversations: () => memory, saveCodexConversation: async (session, thread) => { if (thread) memory.set(session, thread); else memory.delete(session); } });
  const workspace: Workspace = { id: 'codex-folder', name: 'work', kind: 'local', cwd: world.sandbox.work, agent: 'codex' };
  let display = new MessageDisplay('');
  const read = async (id: string): Promise<ReadResult> => {
    const result = await backend.readSession(workspace, id);
    display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
    return result;
  };
  const idle = (id: string, what: string) => until(async () => { const result = await read(id); const screen = codexRead(result)?.screen;
    return result.active && screen?.composer?.empty && !screen.busy && !screen.pending ? result : undefined; }, what);
  const busy = (id: string, what: string) => until(async () => { const result = await read(id); return codexRead(result)?.screen.busy ? result : undefined; }, what);
  /** The whole history read again as a reopened chat would: the last part, then each older page before it. */
  const whole = async (id: string) => {
    display = new MessageDisplay(id); backend.resetRead(workspace.id, id);
    const first = await read(id);
    for (let cursor = first.olderCursor; cursor;) { const page = await backend.readOlderHistory(workspace, id, cursor); display.prependJsonl(page.jsonl, !!page.olderCursor); cursor = page.olderCursor; }
    return display.getMessages().filter(message => message.role === 'user').map(message => message.text);
  };
  return { backend, workspace, memory, read, idle, busy, whole, display: () => display,
    reset: (id: string) => { display = new MessageDisplay(id); backend.resetRead(workspace.id, id); },
    users: () => display.getMessages().filter(message => message.role === 'user').map(message => message.text),
    replies: () => display.getMessages().filter(message => message.role === 'assistant').map(message => message.text),
    /** A saved reply came after the prompt `text`. */
    replied: (text: string) => { const all = display.getMessages(); let at = all.length - 1;
      while (at >= 0 && !(all[at].role === 'user' && all[at].text === text)) at--;
      return at >= 0 && all.slice(at + 1).some(message => message.role === 'assistant' && message.source === 'jsonl' && !!message.text); } };
}
/** A new chat with one reply, idle again. */
export async function started(h: ReturnType<typeof harness>, first = 'hello codex') {
  const created = await h.backend.createSession(h.workspace);
  h.reset(created.id);
  await h.idle(created.id, 'an idle box');
  await h.backend.sendMessage(h.workspace, created.id, first);
  await until(async () => (await h.read(created.id), h.replied(first) || undefined), 'the first reply');
  return { id: created.id, pane: (await h.idle(created.id, 'idle after the first reply')) };
}
export const readFile = (path: string) => readFileSync(path, 'utf8');
