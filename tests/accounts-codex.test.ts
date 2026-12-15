// Account switching with a real Codex CLI (src/backend/accounts.ts, src/main/accounts-service.ts): the ChatGPT sandbox
// of scripts/codex-matrix/ (its own HOME and CODEX_HOME, a loopback fake service as HTTPS proxy with a throwaway CA,
// forged sign-ins with made-up tokens). "The user signs in in a terminal" is a new auth.json written there. Every
// command goes through the real Transport with diagnostics on (content capture included): no token of any sign-in may
// show in what Lectern receives, in the store or in the diagnostics. Nothing reads the real ~/.codex.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startFakeCodex, type FakeCodex } from '../scripts/codex-matrix/fake-codex.mjs';
import { chatgptAuth, codexSandbox, findCodex, type CodexSandbox } from '../scripts/codex-matrix/sandbox.mjs';
import { Transport } from '../src/backend/transport';
import { AccountOps, slotName } from '../src/backend/accounts';
import { AccountsStore } from '../src/main/accounts-store';
import { AccountsService } from '../src/main/accounts-service';
import { accountKey, type AccountStepProgress, type AccountsState } from '../src/shared/accounts';
import { closeDiagnostics, configureDiagnostics, flushDiagnostics } from '../src/diagnostics';

const codex = process.platform === 'win32' ? undefined : findCodex();
const skip = !codex && 'codex is not installed';
const local = { kind: 'local' as const };
let fake: FakeCodex, box: CodexSandbox, undo: () => void, service: AccountsService, store: AccountsStore, ops: AccountOps;
let userData: string, diagnostics: string;
const progress: AccountStepProgress[] = [], pushed: AccountsState[] = [], replies: string[] = [];
/** Every token of every forged sign-in (each must stay on the machine). */
const secrets = new Set<string>();

/** A ChatGPT sign-in for `email` in `account`, with its own refresh token (the user signing in in a terminal). */
function signIn(email: string, account: string, plan: string, refresh: string) {
  const auth = chatgptAuth({ email, account, plan }) as { tokens: Record<string, string> };
  auth.tokens.refresh_token = refresh;
  for (const value of Object.values(auth.tokens)) secrets.add(value);
  writeFileSync(path.join(box.codexHome, 'auth.json'), JSON.stringify(auth, null, 2), { mode: 0o600 });
}
const authFile = () => path.join(box.codexHome, 'auth.json');
const slotFile = (email: string, workspace?: string) => path.join(box.home, '.lectern', 'accounts', 'codex', slotName(accountKey({ cli: 'codex', email, workspace })), 'auth.json');
const refreshOf = (file: string) => (JSON.parse(readFileSync(file, 'utf8')) as { tokens: { refresh_token: string } }).tokens.refresh_token;
const entry = () => store.cli('local', 'codex');
const keyOf = (email: string, workspace?: string) => accountKey({ cli: 'codex', email, workspace });

before(async () => {
  if (skip) return;
  fake = await startFakeCodex({ tls: true, rotate: true, workspaces: { 'acct-acme': 'Acme', 'acct-bob': null, 'acct-carol': 'Carol Co' } });
  box = codexSandbox({ fake, mode: 'chatgpt', binary: codex });
  undo = box.apply();
  diagnostics = mkdtempSync(path.join(tmpdir(), 'lectern-accounts-diag-'));
  configureDiagnostics({ directory: diagnostics, captureContent: true });
  userData = mkdtempSync(path.join(tmpdir(), 'lectern-accounts-store-'));
  signIn('alice@example.com', 'acct-acme', 'team', 'alice-refresh');
  // Records what Lectern receives from the machine.
  const transport = new Transport();
  const recorded = { run: async (...args: Parameters<Transport['run']>) => { const result = await transport.run(...args); replies.push(result.stdout.toString('utf8'), result.stderr); return result; } };
  ops = new AccountOps(recorded as Transport, { codex: 'codex', agy: 'agy' });
  store = new AccountsStore(userData);
  service = new AccountsService({ ops, store, conversations: async () => [], close: async () => { throw new Error('none'); },
    emit: state => pushed.push(state), progress: update => progress.push(update) });
});
after(async () => {
  if (skip) return;
  await store.flush();
  await closeDiagnostics(); configureDiagnostics();
  undo();
  await box.remove();
  await fake.close();
  rmSync(userData, { recursive: true, force: true });
  rmSync(diagnostics, { recursive: true, force: true });
});

test('reads who Codex is signed in as: email, ChatGPT workspace and plan', { skip }, async () => {
  const machine = await service.check(local, 'codex');
  assert.equal(machine.route, 'account');
  assert.equal(machine.current, keyOf('alice@example.com', 'Acme'));
  assert.deepEqual(machine.saved, []);
  assert.equal(store.account(machine.current!)?.plan, 'team');
  assert.match(machine.stamp ?? '', /^\d+:\d+:\d+$/, 'auth.json\'s fingerprint, for later polls to compare');
});

test('a new sign-in moves the current one into its account and leaves Codex signed out until the user signs in', { skip }, async () => {
  const begun = await service.beginLogin('login-1', local, 'codex');
  assert.equal(begun.ok, true, JSON.stringify(begun));
  assert.equal(existsSync(authFile()), false, 'Codex has no sign-in now');
  assert.equal(refreshOf(slotFile('alice@example.com', 'Acme')), 'alice-refresh', 'kept as it was, in its account');
  assert.equal(entry()?.route, 'signed-out');
  assert.deepEqual(entry()?.pending, { kind: 'login', from: keyOf('alice@example.com', 'Acme') });
  assert.deepEqual(await service.checkLogin(local, 'codex'), { state: 'signed-out' }, 'checking before the user signed in');
  const own = path.dirname(slotFile('alice@example.com', 'Acme'));
  assert.equal(readFileSync(slotFile('alice@example.com', 'Acme')).length > 0, true);
  for (const dir of [path.join(box.home, '.lectern'), path.join(box.home, '.lectern', 'accounts'), path.dirname(own), own])
    assert.equal(statSync(dir).mode & 0o777, 0o700, `${dir} is the user's only`);
  assert.equal(statSync(slotFile('alice@example.com', 'Acme')).mode & 0o777, 0o600);
});

test('Check after the user signed in from a terminal keeps the new account (a personal workspace has no name)', { skip }, async () => {
  signIn('bob@example.com', 'acct-bob', 'plus', 'bob-refresh');
  const checked = await service.checkLogin(local, 'codex');
  assert.deepEqual(checked, { state: 'signed-in', identity: { cli: 'codex', email: 'bob@example.com', plan: 'plus' }, known: false, same: false });
  assert.equal(entry()?.current, keyOf('bob@example.com'));
  assert.deepEqual(entry()?.saved, [keyOf('alice@example.com', 'Acme')]);
  assert.equal(entry()?.pending, undefined);
});

test('switching back: the sign-in in use is kept in its account, the target is moved in and checked', { skip }, async () => {
  const result = await service.switchTo('switch-1', local, 'codex', keyOf('alice@example.com', 'Acme'));
  assert.deepEqual(result, { ok: true, identity: { cli: 'codex', email: 'alice@example.com', workspace: 'Acme', plan: 'team' } });
  assert.equal(refreshOf(authFile()), 'alice-refresh');
  assert.equal(refreshOf(slotFile('bob@example.com')), 'bob-refresh');
  assert.equal(existsSync(slotFile('alice@example.com', 'Acme')), false, 'moved, not copied: one place per sign-in');
  assert.deepEqual(entry()?.saved, [keyOf('bob@example.com')]);
  const steps = progress.filter(update => update.op === 'switch-1' && update.state === 'done').map(update => update.step);
  assert.deepEqual(steps, ['usage', 'stash', 'place', 'verify']);
});

test('a token Codex refreshed meanwhile (rotated) is what is kept when switching away', { skip }, async () => {
  // Codex refreshes its sign-in itself (here asked to, through its app-server): the refresh token changes.
  const requests = [{ id: 1, method: 'initialize', params: { clientInfo: { name: 'test', title: 'test', version: '1' } } }, { method: 'initialized' },
    { id: 2, method: 'account/read', params: { refreshToken: true } }].map(line => JSON.stringify(line)).join('\n');
  // Asynchronously: the fake answering the refresh runs in this process.
  await new Promise<void>((resolve, reject) => execFile('sh', ['-c', `{ printf '%s\\n' "$REQS"; sleep 4; } | codex app-server >/dev/null 2>&1`],
    { env: { ...process.env, REQS: requests }, timeout: 30_000 }, error => error ? reject(error) : resolve()));
  assert.equal(fake.refreshes.length, 1);
  const rotated = refreshOf(authFile());
  assert.equal(rotated, 'alice-refresh-r1');
  for (const value of Object.values((JSON.parse(readFileSync(authFile(), 'utf8')) as { tokens: Record<string, string> }).tokens)) secrets.add(value);
  const result = await service.switchTo('switch-2', local, 'codex', keyOf('bob@example.com'));
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(refreshOf(slotFile('alice@example.com', 'Acme')), rotated, 'the rotated token, not the one switched in');
  assert.equal(refreshOf(authFile()), 'bob-refresh');
});

test('the same account signed in again replaces the sign-in kept for it', { skip }, async () => {
  const begun = await service.beginLogin('login-2', local, 'codex');
  assert.equal(begun.ok, true, JSON.stringify(begun));
  const marker = path.join(box.home, '.lectern', 'accounts', 'codex', '.pending');
  const pending = existsSync(marker) ? readFileSync(marker, 'utf8') : '(no marker)';
  assert.equal(existsSync(authFile()), false, `signed out (marker: ${pending})`);
  signIn('bob@example.com', 'acct-bob', 'plus', 'bob-refresh-2');
  const checked = await service.checkLogin(local, 'codex');
  assert.equal(checked.state === 'signed-in' && checked.same && checked.known, true, `${JSON.stringify(checked)} marker: ${pending} slot: ${slotName(keyOf('bob@example.com'))}`);
  assert.equal(existsSync(slotFile('bob@example.com')), false, 'the older sign-in is dropped');
  assert.equal(refreshOf(authFile()), 'bob-refresh-2');
});

test('a new sign-in given up while still signed out puts the account back', { skip }, async () => {
  assert.equal((await service.beginLogin('login-3', local, 'codex')).ok, true);
  assert.equal(existsSync(authFile()), false);
  const cancelled = await service.cancelLogin('cancel-1', local, 'codex', false);
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  assert.equal(refreshOf(authFile()), 'bob-refresh-2');
  assert.equal(entry()?.current, keyOf('bob@example.com'));
  assert.equal(entry()?.pending, undefined);
});

test('given up after the user signed in to another account: kept as an account, or discarded', { skip }, async () => {
  assert.equal((await service.beginLogin('login-4', local, 'codex')).ok, true);
  signIn('carol@example.com', 'acct-carol', 'pro', 'carol-refresh');
  assert.equal((await service.cancelLogin('cancel-2', local, 'codex', true)).ok, true);
  assert.equal(refreshOf(authFile()), 'bob-refresh-2', 'the earlier account is back');
  assert.equal(refreshOf(slotFile('carol@example.com', 'Carol Co')), 'carol-refresh', 'the new sign-in kept');
  assert.ok(entry()?.saved.includes(keyOf('carol@example.com', 'Carol Co')));

  assert.equal((await service.beginLogin('login-5', local, 'codex')).ok, true);
  signIn('dave@example.com', 'acct-dave', 'plus', 'dave-refresh');
  assert.equal((await service.cancelLogin('cancel-3', local, 'codex', false)).ok, true);
  assert.equal(refreshOf(authFile()), 'bob-refresh-2');
  assert.equal(existsSync(slotFile('dave@example.com')), false, 'discarded');
  assert.equal(store.account(keyOf('dave@example.com')), undefined);
});

test('a refused sign-in: the switch is undone and the account is marked to sign in again', { skip }, async () => {
  fake.revokedAccounts.add('acct-acme');
  const result = await service.switchTo('switch-3', local, 'codex', keyOf('alice@example.com', 'Acme'));
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'rejected', JSON.stringify(result));
  assert.equal(result.restored, true);
  assert.equal(refreshOf(authFile()), 'bob-refresh-2', 'bob is back in place');
  assert.equal(existsSync(slotFile('alice@example.com', 'Acme')), true, 'alice\'s sign-in kept, to sign in again later');
  assert.deepEqual(entry()?.expired, [keyOf('alice@example.com', 'Acme')]);
  assert.equal(entry()?.current, keyOf('bob@example.com'));
  fake.revokedAccounts.delete('acct-acme');
});

test('signed in with an API key, or through another model provider: no account to switch, nothing moved', { skip }, async () => {
  const home = process.env.CODEX_HOME!, other = path.join(box.root, 'codex-api');
  mkdirSync(other, { mode: 0o700 });
  // Without the sandbox's forced ChatGPT sign-in (Codex would then ignore an API key).
  const config = readFileSync(path.join(home, 'config.toml'), 'utf8').replace(/^forced_login_method = .*\n/m, '');
  writeFileSync(path.join(other, 'config.toml'), config);
  writeFileSync(path.join(other, 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-test-not-a-real-key-0000' }), { mode: 0o600 });
  secrets.add('sk-test-not-a-real-key-0000');
  process.env.CODEX_HOME = other;
  try {
    assert.equal((await service.check(local, 'codex')).route, 'apikey');
    const refused = await service.switchTo('switch-api', local, 'codex', keyOf('alice@example.com', 'Acme'));
    assert.deepEqual([refused.ok, refused.reason, refused.detail], [false, 'unsupported', 'apikey']);
    assert.equal((await service.beginLogin('login-api', local, 'codex')).reason, 'unsupported');
    assert.equal(existsSync(path.join(other, 'auth.json')), true, 'left as it is');
    writeFileSync(path.join(other, 'config.toml'), `model_provider = "fake"\n${config}`);
    assert.equal((await service.check(local, 'codex')).route, 'custom');
  } finally { process.env.CODEX_HOME = home; }
  assert.equal((await service.check(local, 'codex')).current, keyOf('bob@example.com'));
});

test('no token of any sign-in reaches Lectern: command replies, pushed states, the store and diagnostics', { skip }, async () => {
  await flushDiagnostics();
  await store.flush();
  const files = readdirSync(diagnostics).map(name => readFileSync(path.join(diagnostics, name), 'utf8'));
  assert.ok(files.join('').includes('accounts.status'), 'the account commands were recorded (by tag)');
  const seen = [...replies, ...files, JSON.stringify(pushed), JSON.stringify(progress), readFileSync(path.join(userData, 'accounts.json'), 'utf8')].join('\n');
  assert.ok(secrets.size >= 10);
  for (const secret of secrets) assert.equal(seen.includes(secret), false, `a token reached Lectern: ${secret.slice(0, 12)}…`);
  assert.ok(seen.includes('alice@example.com'), 'who is signed in does');
});
