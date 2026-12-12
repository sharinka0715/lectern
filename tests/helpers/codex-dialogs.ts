// A real Codex CLI for its dialogs' tests (codex-dialogs-backend, codex-dialogs-latency): the sandbox with the dialog
// plans, the fake MCP server and request_permissions; a CodexBackend over a Transport whose every command is recorded
// (its tag) and, for `roundTripMs`, delayed as over SSH; reads into a MessageDisplay; waits for cards.
import { execFileSync } from 'node:child_process';
import { Transport, quoteShell as q } from '../../src/backend/transport';
import { CodexBackend } from '../../src/codex/backend';
import { codexRead } from '../../src/codex/adapter';
import { cliScreen } from '../../src/backend/cli-screen';
import { MessageDisplay } from '../../src/core/message-display';
import type { ReadResult } from '../../src/backend';
import type { Workspace } from '../../src/shared/types';
import type { NativeQuestionScreen } from '../../src/shared/native-question';
import { DEMO_PLANS } from '../../scripts/codex-matrix/plans.mjs';
import { ASYNC_MODELS, DIALOG_PLANS, MCP_SERVER_TOML } from '../../scripts/codex-matrix/dialog-plans.mjs';
import { codexWorld, until } from './codex-sandbox';

export async function dialogWorld(label: string, roundTripMs = 0) {
  const world = await codexWorld({ tmux: label, fake: { plans: { ...DEMO_PLANS, ...DIALOG_PLANS }, models: ASYNC_MODELS },
    features: { request_permissions_tool: true }, extra: MCP_SERVER_TOML });
  const transport = new Transport(undefined, {});
  // Every target command (its tag), each after `roundTripMs` as over SSH.
  const runs: string[] = [];
  const link = new Proxy(transport, { get: (target, key) => key === 'run'
    ? async (...args: Parameters<Transport['run']>) => { runs.push(args[2]?.tag ?? ''); if (roundTripMs) await new Promise(resolve => setTimeout(resolve, roundTripMs)); return target.run(...args); }
    : Reflect.get(target, key) });
  const backend = new CodexBackend(link, (...args) => ['tmux', '-L', label, ...args].map(q).join(' '), world.sandbox.binary);
  const workspace: Workspace = { id: `codex-${label}`, name: 'work', kind: 'local', cwd: world.sandbox.work, agent: 'codex' };
  let display = new MessageDisplay('');
  const read = async (id: string): Promise<ReadResult> => {
    const result = await backend.readSession(workspace, id);
    display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
    return result;
  };
  const timeout = 30_000 + roundTripMs * 120;
  const idle = (id: string) => until(async () => { const result = await read(id); const screen = codexRead(result)?.screen;
    return screen?.composer?.empty && !screen.busy && !screen.dialog ? result : undefined; }, 'an idle box', timeout);
  const permission = (id: string, title: string) => until(async () => { const result = await read(id); const card = cliScreen(result.cli)?.dialog();
    return card?.title === title ? { result, card } : undefined; }, title, timeout);
  const question = (id: string, test: (card: NativeQuestionScreen) => boolean, what: string) =>
    until(async () => { const result = await read(id); const card = cliScreen(result.cli)?.question?.(); return card && test(card) ? { result, card } : undefined; }, what, timeout);
  return {
    world, backend, workspace, read, idle, permission, question, timeout, runs,
    get display() { return display; }, set display(value: MessageDisplay) { display = value; },
    tools: () => display.getMessages().flatMap(message => message.tools),
    /** /permissions typed in the terminal (not by Lectern), row `row` chosen, until the status line says `shown`. */
    async permissions(id: string, row: number, shown: string) {
      const ready = await idle(id), pane = ready.session.paneId!;
      const keys = (...args: string[]) => execFileSync('tmux', ['-L', label, 'send-keys', '-t', pane, ...args]);
      keys('-l', '/permissions');
      await until(async () => codexRead(await read(id))?.screen.composer?.text === '/permissions' || undefined, '/permissions typed', timeout);
      keys('Enter');
      const list = await until(async () => { const dialog = codexRead(await read(id))?.screen.dialog; return dialog?.title === 'Update Model Permissions' ? dialog : undefined; }, 'the permissions list', timeout);
      const from = list.options.findIndex(option => option.focused) + 1;
      for (let step = from; step !== row; step += row > from ? 1 : -1) keys(row > from ? 'Down' : 'Up');
      await until(async () => codexRead(await read(id))?.screen.dialog?.options[row - 1]?.focused || undefined, 'the row', timeout);
      keys('Enter');
      await until(async () => codexRead(await read(id))?.screen.statusLine?.permissions === shown || undefined, shown, timeout);
    },
    prompts: () => display.getMessages().filter(message => message.role === 'user' && message.source === 'jsonl').map(message => message.text),
    async close() { await transport.dispose(); return world.cleanup(); },
  };
}
