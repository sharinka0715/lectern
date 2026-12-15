// Account switching with a real Antigravity CLI (src/backend/accounts.ts, src/main/accounts-service.ts): an isolated
// HOME and scripts/agy-matrix/fake-google.mjs as agy's HTTPS proxy (a throwaway CA in AGY_CA_CERT) answering the token
// refresh `agy login --status` makes. Sign-ins are files with made-up tokens; "the user signs in in a terminal" is
// such a file written there. Through the real Transport with diagnostics on: no token may reach Lectern. Nothing
// reads the real ~/.gemini.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { googleToken, startFakeGoogle, type FakeGoogle } from '../scripts/agy-matrix/fake-google.mjs';
import { findAgy } from '../scripts/agy-matrix/sandbox.mjs';
import { Transport } from '../src/backend/transport';
import { AccountOps, slotName } from '../src/backend/accounts';
import { AccountsStore } from '../src/main/accounts-store';
import { AccountsService } from '../src/main/accounts-service';
import { accountKey } from '../src/shared/accounts';
import { closeDiagnostics, configureDiagnostics, flushDiagnostics } from '../src/diagnostics';

const agy = process.platform === 'win32' ? undefined : findAgy();
const skip = !agy && 'agy is not installed';
const local = { kind: 'local' as const };
let google: FakeGoogle, root: string, home: string, service: AccountsService, store: AccountsStore;
const saved = new Map<string, string | undefined>(), replies: string[] = [], secrets = new Set<string>();
const tokenFile = () => path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
const keyOf = (email: string) => accountKey({ cli: 'agy', email });
const slotFile = (email: string) => path.join(home, '.lectern', 'accounts', 'agy', slotName(keyOf(email)), 'token');
const entry = () => store.cli('local', 'agy');
/** A Google sign-in saved as agy saves one (the user signing in in a terminal). */
function signIn(email: string, refresh: string) {
  const content = googleToken({ email, refresh });
  const parsed = JSON.parse(content) as { token: Record<string, string>; id_token: string };
  for (const value of [parsed.token.access_token!, parsed.token.refresh_token!, parsed.id_token]) secrets.add(value);
  writeFileSync(tokenFile(), content, { mode: 0o600 });
}
const refreshOf = (file: string) => (JSON.parse(readFileSync(file, 'utf8')) as { token: { refresh_token: string } }).token.refresh_token;
const setEnv = (values: Record<string, string | undefined>) => {
  for (const [key, value] of Object.entries(values)) {
    if (!saved.has(key)) saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
};
let diagnostics: string, userData: string;

before(async () => {
  if (skip) return;
  google = await startFakeGoogle();
  root = realpathSync(mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-agy-accounts-')));
  home = path.join(root, 'home');
  mkdirSync(path.join(home, '.gemini', 'antigravity-cli', 'cache'), { recursive: true });
  writeFileSync(path.join(home, '.gemini', 'antigravity-cli', 'cache', 'onboarding.json'),
    JSON.stringify({ consumerOnboardingComplete: true, enterpriseOnboardingComplete: true, onboardingComplete: true }));
  setEnv({ HOME: home, AGY_CLI_DISABLE_AUTO_UPDATE: 'true', AGY_LLM_GATEWAY_URL: undefined, AGY_LLM_GATEWAY_API_KEY: undefined, AGY_ADC_AUTH: undefined,
    GOOGLE_APPLICATION_CREDENTIALS: undefined, GEMINI_API_KEY: undefined, ...google.env });
  diagnostics = mkdtempSync(path.join(tmpdir(), 'lectern-agy-accounts-diag-'));
  userData = mkdtempSync(path.join(tmpdir(), 'lectern-agy-accounts-store-'));
  configureDiagnostics({ directory: diagnostics, captureContent: true });
  signIn('carol@example.com', 'carol-refresh');
  const transport = new Transport();
  const recorded = { run: async (...args: Parameters<Transport['run']>) => { const result = await transport.run(...args); replies.push(result.stdout.toString('utf8'), result.stderr); return result; } };
  store = new AccountsStore(userData);
  service = new AccountsService({ ops: new AccountOps(recorded as Transport, { codex: 'codex', agy: agy! }), store,
    conversations: async () => [], close: async () => { throw new Error('none'); }, emit: () => {}, progress: () => {} });
});
after(async () => {
  if (skip) return;
  await store.flush();
  await closeDiagnostics(); configureDiagnostics();
  for (const [key, value] of saved) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  await google.close();
  for (const dir of [root, diagnostics, userData]) rmSync(dir, { recursive: true, force: true });
});

test('reads who Antigravity CLI is signed in as (agy checks the sign-in with Google first)', { skip }, async () => {
  const machine = await service.check(local, 'agy');
  assert.equal(machine.route, 'account');
  assert.equal(machine.current, keyOf('carol@example.com'));
  assert.ok(google.refreshes >= 1, 'agy refreshed the token through the fake');
  assert.deepEqual(google.external, [], 'nothing else was asked for');
});

test('a new sign-in: the current one is kept in its account, agy is signed out, Check finds the new account', { skip }, async () => {
  assert.equal((await service.beginLogin('login-1', local, 'agy')).ok, true);
  assert.equal(existsSync(tokenFile()), false);
  assert.equal(refreshOf(slotFile('carol@example.com')), 'carol-refresh');
  assert.equal(entry()?.route, 'signed-out');
  assert.deepEqual(await service.checkLogin(local, 'agy'), { state: 'signed-out' });
  signIn('dave@example.com', 'dave-refresh');
  assert.deepEqual(await service.checkLogin(local, 'agy'), { state: 'signed-in', identity: { cli: 'agy', email: 'dave@example.com' }, known: false, same: false });
  assert.deepEqual(entry()?.saved, [keyOf('carol@example.com')]);
});

test('switching between the two accounts moves each sign-in and checks who agy reports', { skip }, async () => {
  const back = await service.switchTo('switch-1', local, 'agy', keyOf('carol@example.com'));
  assert.deepEqual(back, { ok: true, identity: { cli: 'agy', email: 'carol@example.com' } });
  assert.equal(refreshOf(tokenFile()), 'carol-refresh');
  assert.equal(refreshOf(slotFile('dave@example.com')), 'dave-refresh');
  assert.equal(existsSync(slotFile('carol@example.com')), false);
  assert.equal((await service.switchTo('switch-2', local, 'agy', keyOf('dave@example.com'))).ok, true);
  assert.equal(refreshOf(tokenFile()), 'dave-refresh');
});

test('a refused sign-in is undone: the earlier account back, the target marked to sign in again', { skip }, async () => {
  google.revoked.add('carol-refresh');
  const result = await service.switchTo('switch-3', local, 'agy', keyOf('carol@example.com'));
  assert.deepEqual([result.ok, result.reason, result.restored], [false, 'rejected', true], JSON.stringify(result));
  assert.equal(refreshOf(tokenFile()), 'dave-refresh');
  assert.deepEqual(entry()?.expired, [keyOf('carol@example.com')]);
  google.revoked.delete('carol-refresh');
});

test('an enterprise gateway or ADC: no account to switch', { skip }, async () => {
  setEnv({ AGY_LLM_GATEWAY_URL: 'http://127.0.0.1:9/never-used' });
  try {
    assert.equal((await service.check(local, 'agy')).route, 'gateway');
    assert.equal((await service.switchTo('switch-gw', local, 'agy', keyOf('carol@example.com'))).reason, 'unsupported');
  } finally { setEnv({ AGY_LLM_GATEWAY_URL: undefined }); }
  setEnv({ AGY_ADC_AUTH: '1' });
  try { assert.equal((await service.check(local, 'agy')).route, 'adc'); } finally { setEnv({ AGY_ADC_AUTH: undefined }); }
  assert.equal(refreshOf(tokenFile()), 'dave-refresh', 'nothing moved');
  assert.ok(!replies.join('\n').includes('never-used'), 'the gateway address is not reported');
});

test('no token reaches Lectern: replies, the store and diagnostics', { skip }, async () => {
  await flushDiagnostics();
  await store.flush();
  const seen = [...replies, ...readdirSync(diagnostics).map(name => readFileSync(path.join(diagnostics, name), 'utf8')),
    readFileSync(path.join(userData, 'accounts.json'), 'utf8')].join('\n');
  for (const secret of secrets) assert.equal(seen.includes(secret), false, `a token reached Lectern: ${secret.slice(0, 12)}…`);
  assert.ok(seen.includes('carol@example.com'));
});
