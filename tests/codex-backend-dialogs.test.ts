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

// Codex 0.177.4 draws its box while it still loads: before its folder trust check, and after it until it has the model
// list (seconds on a slow network; the fake answers /models late here). A first message sent into that box was refused
// or held there ("Waiting for startup"): it must wait until Codex is ready. Declining trust ends that Codex.
test('codex new chat: the first message waits for Codex to load after the trust card; declining trust ends Codex', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const world = await codexWorld({ tmux: 'cxtrustslow', mode: 'chatgpt', fake: { modelsDelayMs: 6000 } });
  const transport = new Transport(undefined, {});
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', 'cxtrustslow', ...args].map(q).join(' '), world.sandbox.binary);
  // Codex then fetches the model list itself (no catalog copy at launch): its load after the trust card lasts as long as
  // the fake makes it (with the copy it is shorter, and the race was won or lost by timing).
  backend.setAsyncQuestions(true);
  const folder = (name: string): Workspace => ({ id: `codex-${name}`, name, kind: 'local', cwd: world.sandbox.folder(name, { trusted: false }), agent: 'codex' });
  const card = (result: ReadResult) => cliScreen(result.cli)?.dialog();
  try {
    const slow = folder('slow');
    const { id } = await backend.createSession(slow);
    // As the app does (App's launch effect): the first message goes as soon as the conversation reads idle with its box
    // ready; the trust card is answered when it shows. Before the fix the box Codex drew while loading read as ready.
    let trusted = false;
    const statuses = new Set<string>();
    const ready = await until(async () => {
      const result = await backend.readSession(slow, id);
      statuses.add(result.session.status ?? '-');
      const dialog = card(result);
      if (dialog) {
        assert.equal(codexRead(result)?.screen.dialog?.kind, 'trust');
        assert.equal(await backend.answerPermission(slow, id, result.session.paneId!, result.panePid!, dialog, { kind: 'choose', number: 1 }), true);
        trusted = true;
        return undefined;
      }
      return result.session.status === 'idle' && cliScreen(result.cli)?.settingsReady() ? result : undefined;
    }, 'Codex ready for the first message', 60_000);
    assert.ok(trusted, 'nothing goes before the trust card');
    await backend.sendMessage(slow, id, 'first after trust');
    await world.fake.waitFor(request => request.kind === 'main' && JSON.stringify(request.body?.input ?? '').includes('first after trust'), { timeout: 30_000 });
    assert.ok(statuses.has('unknown'), `Codex loading after the trust card reads as not ready: ${[...statuses]}`);
    assert.notEqual(codexRead(ready)?.screen.statusLine?.approval, 'Approval mode unknown');
    assert.equal(world.fake.requests.filter(request => request.kind === 'main').length, 1, 'sent once');

    // Declined ("Back to Agent Command Center"): Codex goes, nothing of the chat is left running.
    const declined = folder('declined');
    const other = await backend.createSession(declined);
    const asking = await until(async () => { const result = await backend.readSession(declined, other.id); return card(result) ? result : undefined; }, 'the trust dialog', 30_000);
    const back = card(asking)!.options.find(option => option.label === 'Back to Agent Command Center')!;
    assert.equal(await backend.answerPermission(declined, other.id, asking.session.paneId!, asking.panePid!, card(asking)!, { kind: 'choose', number: back.number }), true);
    const gone = await backend.readSession(declined, other.id);
    assert.deepEqual([gone.active, gone.session.paneId, gone.session.status], [false, undefined, 'history']);

    // Codex in its Agent Command Center (declined in the terminal here, so it stays): no box, nothing can be sent. It read
    // as idle: a read while the card's decline was ending Codex made the new chat send its first message into a Codex that
    // was gone a moment later (codex-ui-e2e on CI: "not running", the message stuck in that chat's box).
    const center = folder('center');
    const third = await backend.createSession(center);
    const dialog = await until(async () => { const result = await backend.readSession(center, third.id); return card(result) ? result : undefined; }, 'the trust dialog', 30_000);
    const paneId = dialog.session.paneId!;
    const key = (name: string) => transport.run(center, ['tmux', '-L', 'cxtrustslow', 'send-keys', '-t', paneId, name].map(q).join(' '));
    // Down until "Back to Agent Command Center" has the focus (a key Codex gets before it reads keys is lost).
    await until(async () => {
      const options = codexRead(await backend.readSession(center, third.id))?.screen.dialog?.options;
      if (options?.[1]?.focused) return true;
      if (options?.[0]?.focused) await key('Down');
      return undefined;
    }, 'the focus on Back to Agent Command Center', 30_000);
    await key('Enter');
    const inCenter = await until(async () => { const result = await backend.readSession(center, third.id); return codexRead(result)?.screen.view === 'agents-center' ? result : undefined; },
      'the Agent Command Center', 30_000);
    assert.deepEqual([inCenter.active, inCenter.session.paneId, inCenter.session.status], [true, paneId, 'unknown']);
    assert.equal(cliScreen(inCenter.cli)?.settingsReady(), false);
    await assert.rejects(backend.sendMessage(center, third.id, 'not now'), /Codex CLI|输入/);
    await backend.closeSession(center, third.id, paneId, inCenter.panePid!);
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
    // Not the status line Codex draws while it still loads after the trust card ("Permissions unknown": screen.ts codexLoading).
    const loaded = (read: ReadResult) => { const permissions = codexRead(read)?.screen.statusLine?.permissions; return !!permissions && permissions !== 'Permissions unknown'; };
    const result = await until(async () => { const read = await backend.readSession(workspace, id); return codexRead(read)?.screen.composer?.empty && loaded(read) ? read : undefined; }, 'the box with its status line');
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
