// macOS only: Antigravity's keychain items moved by the account commands (account-scripts.ts), in a throwaway keychain
// (`security create-keychain`, deleted afterwards; the user's own keychains are never touched). The values go to the
// slot and back unchanged, an item is updated in place (`add-generic-password -U`, no -A/-T) so its access list stays
// as it was (the authorization dialog must not come back on every switch), and a sign-out for a new sign-in deletes it.
// agy is a stand-in that reports signed out. The authorization dialog itself cannot be automated: manual acceptance.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { AccountOps, slotName } from '../src/backend/accounts';
import { accountKey, type AccountIdentity } from '../src/shared/accounts';

const mac = process.platform === 'darwin';
const security = (...args: string[]) => execFileSync('security', args, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();

test('Antigravity\'s keychain items: moved to the slot and back unchanged, updated in place with their access list kept', { skip: !mac && 'macOS only' }, async () => {
  const root = mkdtempSync('/tmp/lectern-kc-'), home = path.join(root, 'home'), keychain = path.join(root, 'test.keychain-db');
  try {
    mkdirSync(path.join(home, '.gemini', 'antigravity-cli'), { recursive: true });
    // A stand-in agy: signed out (the switch checks who it is only after a sign-out).
    const agy = path.join(root, 'agy');
    writeFileSync(agy, '#!/bin/sh\necho "Error: not signed in; run \'agy login\' to sign in" >&2\nexit 1\n');
    chmodSync(agy, 0o755);
    security('create-keychain', '-p', 'lectern-test', keychain);
    security('set-keychain-settings', keychain);
    security('unlock-keychain', '-p', 'lectern-test', keychain);
    const carol = 'go-keyring-base64:' + Buffer.from(JSON.stringify({ token: { refresh_token: 'carol-refresh' } })).toString('base64');
    // As agy (go-keyring, through /usr/bin/security) and the desktop app would: an access list naming apps.
    security('add-generic-password', '-s', 'gemini', '-a', 'antigravity', '-w', carol, '-T', '/usr/bin/security', '-T', '/usr/bin/true', keychain);
    const access = () => security('dump-keychain', '-a', keychain).split(/\n(?=keychain: )/).find(item => item.includes('"gemini"'))!
      .replace(/^.*(?:mdat|cdat).*$/gm, '');
    const before = access();
    // `security` through a wrapper that logs its arguments: no value may ever be among them (ps shows every user's).
    const bin = path.join(root, 'bin'), log = path.join(root, 'security-argv.log');
    mkdirSync(bin);
    writeFileSync(path.join(bin, 'security'), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\nexec /usr/bin/security "$@"\n`);
    chmodSync(path.join(bin, 'security'), 0o755);
    const env = { PATH: [bin, '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'), HOME: home, LC_ALL: 'C' };
    const transport = { run: (_machine: unknown, script: string) => new Promise<{ stdout: Buffer; stderr: string }>((resolve, reject) =>
      execFile('/bin/sh', ['-c', script], { env, cwd: home, timeout: 60_000 }, (error, stdout, stderr) => error && !stdout ? reject(error) : resolve({ stdout: Buffer.from(stdout), stderr }))) };
    const ops = new AccountOps(transport as never, { codex: 'codex', agy }, keychain);
    const local = { kind: 'local' as const };
    const carolId: AccountIdentity = { cli: 'agy', email: 'carol@example.com' }, daveId: AccountIdentity = { cli: 'agy', email: 'dave@example.com' };
    const slot = (identity: AccountIdentity) => path.join(home, '.lectern', 'accounts', 'agy', slotName(accountKey(identity)));
    const status = await ops.status(local, 'agy');
    assert.deepEqual(status.items, ['kc-antigravity']);
    // Switching away keeps the item (its value is replaced next) and puts its value in carol's slot.
    assert.deepEqual(await ops.stash(local, carolId, 'switch', slotName(accountKey(daveId))), { ok: true, moved: true });
    assert.equal(readFileSync(path.join(slot(carolId), 'kc-antigravity'), 'utf8').trim(), carol);
    // dave's sign-in, kept earlier: put in place, the item updated in place.
    const dave = 'go-keyring-base64:' + Buffer.from(JSON.stringify({ token: { refresh_token: 'dave-refresh' } })).toString('base64');
    mkdirSync(slot(daveId), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(slot(daveId), 'kc-antigravity'), dave, { mode: 0o600 });
    assert.deepEqual(await ops.place(local, 'agy', slotName(accountKey(daveId))), { ok: true });
    assert.equal(security('find-generic-password', '-s', 'gemini', '-a', 'antigravity', '-w', keychain).trim(), dave);
    assert.equal(existsSync(path.join(slot(daveId), 'kc-antigravity')), false, 'moved, not copied');
    assert.equal(access(), before, 'the item\'s access list is unchanged');
    // Back to carol: her value exactly as it was.
    assert.equal((await ops.stash(local, daveId, 'switch', slotName(accountKey(carolId)))).ok, true);
    assert.equal((await ops.place(local, 'agy', slotName(accountKey(carolId)))).ok, true);
    assert.equal(security('find-generic-password', '-s', 'gemini', '-a', 'antigravity', '-w', keychain).trim(), carol);
    assert.equal(access(), before);
    // A sign-out for a new sign-in deletes the item (agy then signs in afresh).
    assert.deepEqual(await ops.stash(local, carolId, 'login'), { ok: true, moved: true });
    assert.throws(() => security('find-generic-password', '-s', 'gemini', '-a', 'antigravity', keychain));
    assert.equal(readFileSync(path.join(slot(carolId), 'kc-antigravity'), 'utf8').trim(), carol);
    const runs = readFileSync(log, 'utf8');
    assert.match(runs, /^-i$/m, 'values went back through security -i');
    for (const secret of [carol, dave, carol.slice(18, 60), dave.slice(18, 60)]) assert.ok(!runs.includes(secret), 'a value among security\'s arguments');
  } finally {
    try { security('delete-keychain', keychain); } catch { /* not created */ }
    rmSync(root, { recursive: true, force: true });
  }
});
