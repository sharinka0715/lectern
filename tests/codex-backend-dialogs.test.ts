// A real Codex CLI's dialogs through CodexBackend (sandbox, loopback fake, private tmux): a folder's trust on the first
// start there, a command's approval, both answered from their cards (arrows checked, then Enter); a resume with full
// access. Skipped where codex is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { CodexBackend } from '../src/codex/backend';
import { codexRead } from '../src/codex/adapter';
import { cliScreen } from '../src/backend/cli-screen';
import { MessageDisplay } from '../src/core/message-display';
import type { ReadResult } from '../src/backend';
import type { Workspace } from '../src/shared/types';
import { DEMO_PLANS } from '../scripts/codex-matrix/plans.mjs';
import { codexWorld, skipWithoutCodex, until } from './helpers/codex-sandbox';

test('codex dialogs: folder trust and a command approval answered from cards; full access on resume', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const world = await codexWorld({ tmux: 'cxdialogs', fake: { plans: DEMO_PLANS } });
  const transport = new Transport(undefined, {});
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', 'cxdialogs', ...args].map(q).join(' '), world.sandbox.binary);
  const workspace: Workspace = { id: 'codex-untrusted', name: 'untrusted', kind: 'local', cwd: world.sandbox.untrusted, agent: 'codex' };
  let display = new MessageDisplay('');
  const read = async (id: string): Promise<ReadResult> => {
    const result = await backend.readSession(workspace, id);
    display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
    return result;
  };
  const card = (result: ReadResult) => cliScreen(result.cli)?.dialog();
  try {
    // The first start in a folder Codex does not trust yet: its question is the user's (a card), never answered by Lectern.
    const created = await backend.createSession(workspace);
    const id = created.id;
    display = new MessageDisplay(id);
    const asking = await until(async () => { const result = await read(id); return card(result) ? result : undefined; }, 'the trust dialog');
    assert.equal(codexRead(asking)?.screen.dialog?.kind, 'trust');
    assert.deepEqual([asking.nativeStatus, asking.nativeWaitingFor], ['waiting', 'dialog open']);
    const trust = card(asking)!;
    assert.equal(trust.kind, 'native-dialog');
    assert.equal(trust.options[0].label, 'Trust and continue');
    await assert.rejects(backend.sendMessage(workspace, id, 'too early'), /Codex CLI|输入/);
    assert.equal(await backend.answerPermission(workspace, id, asking.session.paneId!, asking.panePid!, trust, { kind: 'choose', number: 1 }), true);
    const idle = await until(async () => { const result = await read(id); return codexRead(result)?.screen.composer?.empty && backend.threadOf(id) !== id ? result : undefined; }, 'the box after trusting');
    assert.equal(idle.nativeStatus, 'idle');
    // A command that leaves the sandbox: its approval is a permission card; "Yes, proceed" runs it.
    await backend.sendMessage(workspace, id, 'touch it cx:escalate');
    const approval = await until(async () => { const result = await read(id); return card(result) ? result : undefined; }, 'the approval');
    assert.deepEqual([codexRead(approval)?.screen.dialog?.kind, approval.nativeWaitingFor], ['exec', 'permission prompt']);
    const permission = card(approval)!;
    assert.equal(permission.kind, undefined);
    const yes = permission.options.find(option => option.label.startsWith('Yes, proceed'))!;
    assert.equal(await backend.answerPermission(workspace, id, approval.session.paneId!, approval.panePid!, permission, { kind: 'choose', number: yes.number }), true);
    await until(async () => (await read(id), display.getMessages().some(message => message.role === 'assistant' && message.text.includes('Escalated command result')) || undefined), 'the reply after approving');
    // Full access: Codex starts with no approvals and no sandbox, and the status line and mode say so.
    const last = await until(async () => { const result = await read(id); return codexRead(result)?.screen.composer?.empty && !codexRead(result)?.screen.busy ? result : undefined; }, 'idle before closing');
    await backend.closeSession(workspace, id, last.session.paneId!, last.panePid!);
    const resumed = await backend.resumeSession(workspace, id, true);
    assert.ok(resumed.paneId);
    // The box can show a frame before the status line under it.
    const bypass = await until(async () => { const result = await read(id); return codexRead(result)?.screen.composer?.empty && codexRead(result)?.screen.statusLine?.permissions ? result : undefined; }, 'the box with full access');
    assert.equal(codexRead(bypass)?.bypass, true);
    assert.equal(cliScreen(bypass.cli)?.executionMode()?.mode, 'bypassPermissions');
    assert.equal(codexRead(bypass)?.screen.statusLine?.permissions, 'Full Access');
  } finally {
    await transport.dispose();
    assert.deepEqual(await world.cleanup(), []);
  }
});

test('codex: a new chat with full access: no consent; where the folder is not trusted yet, its trust dialog first', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const world = await codexWorld({ tmux: 'cxbypassnew', fake: { plans: DEMO_PLANS } });
  const transport = new Transport(undefined, {});
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', 'cxbypassnew', ...args].map(q).join(' '), world.sandbox.binary);
  const folder = (id: string, cwd: string): Workspace => ({ id, name: id, kind: 'local', cwd, agent: 'codex' });
  const fullAccess = async (workspace: Workspace, id: string) => {
    const result = await until(async () => { const read = await backend.readSession(workspace, id); return codexRead(read)?.screen.composer?.empty && codexRead(read)?.screen.statusLine?.permissions ? read : undefined; }, 'the box with its status line');
    assert.deepEqual([codexRead(result)?.bypass, cliScreen(result.cli)?.executionMode()?.mode, codexRead(result)?.screen.statusLine?.permissions], [true, 'bypassPermissions', 'Full Access']);
  };
  try {
    // A trusted folder: nothing asks; the start saw Full Access (nothing to tell).
    const work = folder('codex-bypass-work', world.sandbox.work);
    const started = await backend.createSession(work, undefined, {}, null, true);
    assert.equal(started.bypassUnavailable, undefined);
    await fullAccess(work, started.id);
    // Not trusted yet: Codex asks about the folder first (a card, the user's to answer), then runs with full access.
    const untrusted = folder('codex-bypass-untrusted', world.sandbox.untrusted);
    const asked = await backend.createSession(untrusted, undefined, {}, null, true);
    assert.equal(asked.bypassUnavailable, undefined, 'nothing told before the trust is answered');
    const dialog = await until(async () => { const read = await backend.readSession(untrusted, asked.id); return cliScreen(read.cli)?.dialog() ? read : undefined; }, 'the trust dialog');
    assert.equal(codexRead(dialog)?.screen.dialog?.kind, 'trust');
    assert.equal(await backend.answerPermission(untrusted, asked.id, dialog.session.paneId!, dialog.panePid!, cliScreen(dialog.cli)!.dialog()!, { kind: 'choose', number: 1 }), true);
    await fullAccess(untrusted, asked.id);
  } finally {
    await transport.dispose();
    assert.deepEqual(await world.cleanup(), []);
  }
});
