// AccountsService (src/main/accounts-service.ts) against machines kept in memory: per-account usage (a running
// conversation's reading first, the latest one otherwise; recorded before a switch; one record per account across
// machines), a machine lost part way through a switch and recovered, a slot holding another account.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AccountsStore } from '../src/main/accounts-store';
import { AccountsService } from '../src/main/accounts-service';
import { slotName, type CliStatus, type StepReply } from '../src/backend/accounts';
import { accountKey, type AccountCli, type AccountIdentity } from '../src/shared/accounts';
import type { WorkspaceEndpoint } from '../src/shared/types';
import { endpointKey } from '../src/shared/quit';

const alice: AccountIdentity = { cli: 'codex', email: 'alice@example.com', workspace: 'Acme', plan: 'team' };
const bob: AccountIdentity = { cli: 'codex', email: 'bob@example.com', plan: 'plus' };
const local: WorkspaceEndpoint = { kind: 'local' }, gpu: WorkspaceEndpoint = { kind: 'ssh', host: 'gpu-box' };

/** A machine's CLI: the identity whose sign-in is in place, the slots, the marker; `fail` throws at a step once. */
interface Machine { active?: AccountIdentity; slots: Map<string, AccountIdentity>; pending?: CliStatus['pending']; fail?: string; stamp?: string; statuses?: number; activeState?: CliStatus['active']; route?: CliStatus['route'] }
function fakeOps(machines: Map<string, Machine>) {
  const of = (endpoint: WorkspaceEndpoint) => machines.get(endpointKey(endpoint))!;
  const trip = (machine: Machine, step: string) => { if (machine.fail === step) { machine.fail = undefined; throw new Error('SSH connection lost'); } };
  return {
    async status(endpoint: WorkspaceEndpoint, _cli: AccountCli): Promise<CliStatus> {
      const machine = of(endpoint);
      machine.statuses = (machine.statuses ?? 0) + 1;
      trip(machine, 'status');
      const route = machine.route ?? (machine.active ? 'account' : 'signed-out');
      return { system: 'Linux', ...(machine.stamp && { stamp: machine.stamp }), route, ...(route === 'account' && machine.active && { identity: machine.active }),
        active: machine.activeState ?? (machine.active ? 'present' : 'absent'),
        items: [], slots: [...machine.slots].map(([slot, identity]) => ({ slot, holds: true, identity })), ...(machine.pending && { pending: machine.pending }) };
    },
    async scan() { return []; },
    async stash(endpoint: WorkspaceEndpoint, identity: AccountIdentity, kind: 'switch' | 'login', to?: string): Promise<StepReply> {
      const machine = of(endpoint); trip(machine, 'stash');
      const slot = slotName(accountKey(identity));
      machine.pending = { kind, from: slot, ...(to && { to }) };
      if (machine.active) machine.slots.set(slot, machine.active);
      machine.active = undefined;
      return { ok: true, moved: true };
    },
    async place(endpoint: WorkspaceEndpoint, _cli: AccountCli, slot: string): Promise<StepReply> {
      const machine = of(endpoint); trip(machine, 'place');
      const held = machine.slots.get(slot);
      if (!held) return { ok: false, error: 'missing-slot' };
      if (machine.active) return { ok: false, error: 'occupied' };
      machine.active = held; machine.slots.delete(slot);
      return { ok: true };
    },
    async commit(endpoint: WorkspaceEndpoint, _cli: AccountCli, drop?: string): Promise<StepReply> {
      const machine = of(endpoint); machine.pending = undefined; if (drop) machine.slots.delete(drop); return { ok: true };
    },
    async discard(endpoint: WorkspaceEndpoint): Promise<StepReply> { of(endpoint).active = undefined; return { ok: true }; },
    async forget(endpoint: WorkspaceEndpoint, _cli: AccountCli, slot: string): Promise<StepReply> { of(endpoint).slots.delete(slot); return { ok: true }; },
  };
}

function setup(machines: Map<string, Machine>) {
  const dir = mkdtempSync(path.join(tmpdir(), 'lectern-accounts-service-'));
  let now = Date.UTC(2026, 11, 15, 10, 0, 0);
  const store = new AccountsStore(dir);
  const service = new AccountsService({ ops: fakeOps(machines), store, conversations: async () => [], close: async () => { throw new Error('none'); },
    emit: () => {}, progress: () => {}, now: () => now, title: (_ws, sid) => `Chat ${sid}` });
  return { store, service, dir, tick: (ms: number) => { now += ms; }, now: () => now, cleanup: async () => { await store.flush(); rmSync(dir, { recursive: true, force: true }); } };
}
const codexLine = (used: number, sessionId = 's1') => ({ sessionId, modelId: 'gpt-fake', quotaPlan: 'team',
  quotaWindows: [{ label: '5h', minutes: 300, usedPercentage: used, resetsAt: 1_900_000_000 }, { label: 'weekly', minutes: 10_080, usedPercentage: 50 }] });
const running = (workspaceId: string, sessionId: string, used: number) =>
  ({ workspaceId, sessionId, paneId: '%1', statusLineManaged: true, statusLine: codexLine(used, sessionId) });
const folder = (endpoint: WorkspaceEndpoint) => ({ ...endpoint, agent: 'codex' });

test('a running conversation\'s quota is its account\'s live reading; once nothing runs it is the cached one', async () => {
  const machines = new Map([['local', { active: alice, slots: new Map() } as Machine]]);
  const { store, service, tick, now, cleanup } = setup(machines);
  try {
    service.observe(running('w1', 's1', 23), folder(local));
    assert.equal(store.account(accountKey(alice))?.usage, undefined, 'the machine was not checked yet: no reading counts');
    await service.check(local, 'codex');
    service.observe(running('w1', 's1', 23), folder(local));
    let usage = service.state().accounts.find(account => account.key === accountKey(alice))!.usage!;
    assert.deepEqual([usage.windows?.[0]?.usedPercentage, usage.live, usage.machine, usage.title, usage.at], [23, true, 'local', 'Chat s1', now()]);
    tick(30_000);
    service.observe({ workspaceId: 'w1', sessionId: 's1' }, folder(local));
    usage = service.state().accounts.find(account => account.key === accountKey(alice))!.usage!;
    assert.deepEqual([usage.windows?.[0]?.usedPercentage, usage.live], [23, false], 'the conversation stopped: the same figures, cached');
  } finally { await cleanup(); }
});

test('one record per account across machines: the newest reading from any machine wins', async () => {
  const machines = new Map([['local', { active: alice, slots: new Map() } as Machine], [endpointKey(gpu), { active: alice, slots: new Map() } as Machine]]);
  const { store, service, tick, cleanup } = setup(machines);
  try {
    await service.check(local, 'codex'); await service.check(gpu, 'codex');
    service.observe(running('w1', 's1', 10), folder(local));
    tick(1000);
    service.observe(running('w2', 's2', 40), folder(gpu));
    const usage = store.account(accountKey(alice))!.usage!;
    assert.deepEqual([usage.windows?.[0]?.usedPercentage, usage.machine], [40, endpointKey(gpu)]);
    assert.equal(store.list().length, 1);
    assert.equal(store.observe(accountKey(alice), { ...usage, at: usage.at - 5000, windows: [] }), false, 'an older reading is not kept');
  } finally { await cleanup(); }
});

test('switching records the leaving account\'s usage as before the switch, and moves each sign-in', async () => {
  const machines = new Map([['local', { active: alice, slots: new Map([[slotName(accountKey(bob)), bob]]) } as Machine]]);
  const { store, service, cleanup } = setup(machines);
  try {
    await service.check(local, 'codex');
    service.observe(running('w1', 's1', 61), folder(local));
    const result = await service.switchTo('op', local, 'codex', accountKey(bob));
    assert.deepEqual(result, { ok: true, identity: bob });
    assert.equal(store.account(accountKey(alice))!.usage!.beforeSwitch, true);
    assert.equal(store.account(accountKey(alice))!.usage!.windows![0]!.usedPercentage, 61);
    assert.equal(machines.get('local')!.active, bob);
    assert.deepEqual([...machines.get('local')!.slots.values()], [alice]);
    assert.deepEqual(store.cli('local', 'codex')?.saved, [accountKey(alice)]);
  } finally { await cleanup(); }
});

test('a machine lost part way keeps its marker; checking again puts the earlier account back', async () => {
  const machines = new Map([['local', { active: alice, slots: new Map([[slotName(accountKey(bob)), bob]]), fail: 'place' } as Machine]]);
  const { store, service, cleanup } = setup(machines);
  try {
    await service.check(local, 'codex');
    const result = await service.switchTo('op', local, 'codex', accountKey(bob));
    assert.deepEqual([result.ok, result.reason, result.failedStep], [false, 'lost', 'place']);
    assert.equal(machines.get('local')!.active, undefined, 'the earlier sign-in was moved away when the machine was lost');
    await service.check(local, 'codex');
    assert.equal(store.cli('local', 'codex')?.pending?.kind, 'switch', 'the dialog opens on the unfinished switch');
    const recovered = await service.recover('op2', local, 'codex');
    assert.equal(recovered.restored, true, JSON.stringify(recovered));
    assert.equal(machines.get('local')!.active, alice);
    assert.equal(machines.get('local')!.pending, undefined);
    assert.equal(store.cli('local', 'codex')?.current, accountKey(alice));
  } finally { await cleanup(); }
});

test('a slot holding another account: the switch is undone and that sign-in kept as the account it is', async () => {
  const carol: AccountIdentity = { cli: 'codex', email: 'carol@example.com', workspace: 'Acme', plan: 'team' };
  const machines = new Map([['local', { active: alice, slots: new Map([[slotName(accountKey(bob)), carol]]) } as Machine]]);
  const { store, service, cleanup } = setup(machines);
  try {
    await service.check(local, 'codex');
    store.remember(bob);
    const result = await service.switchTo('op', local, 'codex', accountKey(bob));
    assert.deepEqual([result.ok, result.reason, result.restored, result.identity?.email], [false, 'mismatch', true, 'carol@example.com']);
    assert.equal(machines.get('local')!.active, alice);
    assert.ok(machines.get('local')!.slots.has(slotName(accountKey(carol))));
  } finally { await cleanup(); }
});

test('Antigravity\'s quota groups are kept per account', async () => {
  const carol: AccountIdentity = { cli: 'agy', email: 'carol@example.com' };
  const machines = new Map([['local', { active: carol, slots: new Map() } as Machine]]);
  const { store, service, cleanup } = setup(machines);
  try {
    await service.check(local, 'agy');
    service.observe({ workspaceId: 'w', sessionId: 's', paneId: '%2', statusLineManaged: true, statusLine: { sessionId: 's', modelId: 'gemini',
      agyQuota: { current: 'gemini', groups: { gemini: { fiveHour: { usedPercentage: 18 } }, '3p': { sevenDay: { usedPercentage: 72 } } } } } as never }, { kind: 'local', agent: 'agy' });
    assert.deepEqual(store.account(accountKey(carol))!.usage!.groups, { gemini: { fiveHour: { usedPercentage: 18 } }, '3p': { sevenDay: { usedPercentage: 72 } } });
  } finally { await cleanup(); }
});

test('unprompted, the CLI is asked again only for a machine never checked or when its sign-in file\'s fingerprint changed', async () => {
  const machine: Machine = { active: alice, slots: new Map(), stamp: '11:100:5' };
  const { service, store, cleanup } = setup(new Map([['local', machine]]));
  const settle = () => new Promise(resolve => setTimeout(resolve, 20));
  const poll = (stamp?: string) => service.observe({ ...running('w1', 's1', 20), ...(stamp && { accountStamp: stamp }) }, folder(local));
  try {
    poll('11:100:5');
    await settle();
    assert.equal(machine.statuses, 1, 'never checked: once');
    assert.equal(store.cli('local', 'codex')?.stamp, '11:100:5');
    for (let i = 0; i < 5; i++) { poll('11:100:5'); poll(); }
    await settle();
    assert.equal(machine.statuses, 1, 'the same fingerprint (or none reported): the last check stands');
    machine.active = bob; machine.stamp = '11:130:9';
    poll('11:130:9');
    await settle();
    assert.equal(machine.statuses, 2, 'the file changed: asked again');
    assert.equal(store.cli('local', 'codex')?.current, accountKey(bob));
    poll('11:130:9'); poll('11:130:9');
    await settle();
    assert.equal(machine.statuses, 2);
    machine.fail = 'status';
    poll('12:0:1');
    await settle();
    poll('12:0:1');
    await settle();
    assert.equal(machine.statuses, 3, 'a failed check is not retried for the same fingerprint');
  } finally { await cleanup(); }
});

test('signed-in CLI with no tracked credential file or keychain item is refused as elsewhere instead of silently skipping stash', async () => {
  const carol: AccountIdentity = { cli: 'agy', email: 'carol@example.com' };
  const dave: AccountIdentity = { cli: 'agy', email: 'dave@example.com' };
  const remote: Machine = { active: carol, activeState: 'absent', slots: new Map([[slotName(accountKey(dave)), dave]]) };
  const { store, service, cleanup } = setup(new Map([[endpointKey(gpu), remote]]));
  try {
    const checked = await service.check(gpu, 'agy');
    assert.equal(checked.route, 'account');
    assert.equal(checked.reason, 'elsewhere');
    const login = await service.beginLogin('op-login', gpu, 'agy');
    assert.deepEqual([login.ok, login.reason, login.detail], [false, 'unsupported', 'elsewhere']);
    const sw = await service.switchTo('op-switch', gpu, 'agy', accountKey(dave));
    assert.deepEqual([sw.ok, sw.reason, sw.detail], [false, 'unsupported', 'elsewhere']);
    // Even if verification temporarily returns unverified while active is absent, stash is refused rather than skipped
    store.setMachine(endpointKey(gpu), gpu, 'agy', { route: 'account', current: accountKey(carol), saved: [accountKey(dave)], checkedAt: Date.now() });
    remote.route = 'unverified';
    const unverifiedLogin = await service.beginLogin('op-unverified', gpu, 'agy');
    assert.deepEqual([unverifiedLogin.ok, unverifiedLogin.failedStep, unverifiedLogin.reason, unverifiedLogin.detail], [false, 'stash', 'unsupported', 'elsewhere']);
    assert.equal(store.cli(endpointKey(gpu), 'agy')?.reason, 'elsewhere');
  } finally { await cleanup(); }
});
