// A Codex CLI rewind through the controller (another CLI rewinds by prompts: Controller.promptRewind): the prompt Codex
// puts back into its box goes into Lectern's (turnControls.restoredDraft). A poll's read begun during the rewind saw
// Codex's box still empty and, applied after the rewind had ended, dropped what the rewind had put back: Lectern's box
// stayed empty with the prompt in Codex's (codex-commands-e2e, now and then on CI; locally under CPU load).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import type { ReadResult } from '../src/backend';
import { Controller } from '../src/main/controller';
import type { WorkspaceStore } from '../src/main/store';
import { parseCodexScreen } from '../src/codex/screen';
import { fixtures, lineageOf, linesOf } from './helpers/codex-fixtures';
import { CodexTopology, translateLines } from '../src/codex/transcript';

const files = fixtures('activity'), root = files.find(file => file.meta.threadSource !== 'subagent')!;
const context = lineageOf(files, root).parts[0].context;
const screen = (name: string) => parseCodexScreen(readFileSync(new URL(`./fixtures/codex/screens/${name}`, import.meta.url), 'utf8'));

test('codex rewind: a read begun during the rewind (the box still empty) keeps the prompt put back for Lectern\'s box', async () => {
  const workspace = { id: 'codexrewind', kind: 'local', cwd: '/home/user/project', agent: 'codex' };
  const records = translateLines(linesOf(root.bytes), context, new CodexTopology());
  const empty = screen('idle-empty.ansi'), holding = screen('draft.ansi');
  let first = true, rewinding = false, putBack: string | undefined, release!: () => void, stale: Promise<unknown> | undefined;
  const late = new Promise<void>(resolve => { release = resolve; });
  const controller: Controller = new Controller({ get: () => workspace } as unknown as WorkspaceStore, {
    resetRead() {}, dispose() {}, isSshDisconnected: () => false,
    readSession: async (): Promise<ReadResult> => {
      const during = rewinding, jsonl = Buffer.from(first ? records.map(record => JSON.stringify(record) + '\n').join('') : ''), reset = first;
      first = false;
      // A read begun during the rewind (its capture: the box still empty) returns after it.
      if (during) await late;
      const box = !during && putBack ? { ...holding, composer: { ...holding.composer!, text: putBack } } : empty;
      return { session: { id: root.meta.id, title: 'Chat', mapping: 'exact', paneId: '%5', status: 'idle' }, panePid: 42, viewport: '', screen: '',
        nativeStatus: 'idle', active: true, jsonl, reset, hasMore: false, cli: { kind: 'codex', read: { screen: box } } } as unknown as ReadResult;
    },
    rewindToPrompts: async (_workspace: unknown, _session: string, _pane: string, _pid: number, prompts: string[]) => {
      rewinding = true;
      stale = controller.refresh(workspace.id, root.meta.id);
      await new Promise(resolve => setTimeout(resolve, 20));
      rewinding = false;
      putBack = prompts[0];
      setTimeout(release, 20);
    },
  } as never);
  try {
    await controller.watchSession(workspace.id, root.meta.id);
    await controller.refresh(workspace.id, root.meta.id);
    const prompt = controller.currentSnapshot!.messages.find(message => message.role === 'user' && message.source === 'jsonl' && message.rewindUuid && !message.steer)!;
    await controller.turnAction(workspace.id, root.meta.id, '%5', 42, { kind: 'rewindTo', uuid: prompt.rewindUuid! });
    await stale;
    const after = await controller.refresh(workspace.id, root.meta.id);
    assert.equal(after?.turnControls?.restoredDraft, prompt.text, 'the prompt put back, for Lectern\'s box');
  } finally { await controller.dispose(); }
});
