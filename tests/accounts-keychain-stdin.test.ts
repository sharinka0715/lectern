// The keychain steps of account switching (account-scripts.ts) on any POSIX machine: a stand-in `uname` says Darwin and
// a stand-in `security` keeps items in a file, logs the arguments of every run, and reads commands from its standard
// input with -i (a line longer than 4096 bytes fails, as a line buffer would). Values must never be in any process's
// arguments (macOS lists every user's command lines), are written back only through `security -i`, checked by reading
// them back, and an item is deleted (signing out for a new sign-in) only when its value can be written back.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AccountOps, slotName } from '../src/backend/accounts';
import { accountKey, type AccountIdentity } from '../src/shared/accounts';

const posix = process.platform !== 'win32';
const FAKE_SECURITY = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const dir = process.env.FAKE_SECURITY_DIR, file = path.join(dir, 'items.json');
fs.appendFileSync(path.join(dir, 'argv.log'), JSON.stringify(process.argv.slice(2)) + '\\n');
const items = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
const save = () => fs.writeFileSync(file, JSON.stringify(items));
function run(args) {
  const at = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
  const key = at('-s') + '\\t' + at('-a');
  if (args[0] === 'find-generic-password') { if (!(key in items)) return 44; if (args.includes('-w')) process.stdout.write(items[key] + '\\n'); return 0; }
  if (args[0] === 'delete-generic-password') { if (!(key in items)) return 44; delete items[key]; save(); return 0; }
  if (args[0] === 'add-generic-password') { if (key in items && !args.includes('-U')) return 45; items[key] = at('-w'); save(); return 0; }
  return 1;
}
function split(line) {
  const out = []; let word = '', quoted = false, any = false;
  for (const ch of line) {
    if (ch === '"') { quoted = !quoted; any = true; continue; }
    if (!quoted && /\\s/.test(ch)) { if (any || word) out.push(word); word = ''; any = false; continue; }
    word += ch;
  }
  if (any || word) out.push(word);
  return out;
}
if (process.argv[2] === '-i') {
  for (const line of fs.readFileSync(0, 'utf8').split('\\n')) if (line.trim()) { if (Buffer.byteLength(line) > 4095) process.exit(9); run(split(line)); }
  process.exit(0);
}
process.exit(run(process.argv.slice(2)));
`;
const value = (refresh: string) => 'go-keyring-base64:' + Buffer.from(JSON.stringify({ token: { refresh_token: refresh, access_token: `access-${refresh}` } })).toString('base64');

/** A HOME, stand-ins for uname (Darwin), security and agy (signed out), and the account commands run through sh there. */
function setup() {
  const root = mkdtempSync(path.join(tmpdir(), 'lectern-kc-stdin-')), bin = path.join(root, 'bin'), home = path.join(root, 'home'), store = path.join(root, 'security');
  for (const dir of [bin, home, store]) mkdirSync(dir, { recursive: true });
  const write = (name: string, text: string) => { writeFileSync(path.join(bin, name), text); chmodSync(path.join(bin, name), 0o755); };
  write('uname', '#!/bin/sh\necho Darwin\n');
  write('security', FAKE_SECURITY);
  write('agy', '#!/bin/sh\necho "Error: not signed in; run \'agy login\' to sign in" >&2\nexit 1\n');
  const env = { PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'), HOME: home, FAKE_SECURITY_DIR: store, LC_ALL: 'C' };
  const transport = { run: (_machine: unknown, script: string) => new Promise<{ stdout: Buffer; stderr: string }>((resolve, reject) =>
    execFile('/bin/sh', ['-c', script], { env, cwd: home, timeout: 30_000, maxBuffer: 1 << 22 }, (error, stdout, stderr) =>
      error && !stdout ? reject(error) : resolve({ stdout: Buffer.from(stdout), stderr }))) };
  const items = () => existsSync(path.join(store, 'items.json')) ? JSON.parse(readFileSync(path.join(store, 'items.json'), 'utf8')) as Record<string, string> : {};
  const setItem = (account: string, text: string) => writeFileSync(path.join(store, 'items.json'), JSON.stringify({ ...items(), [`gemini\t${account}`]: text }));
  const argv = () => existsSync(path.join(store, 'argv.log')) ? readFileSync(path.join(store, 'argv.log'), 'utf8') : '';
  const slot = (identity: AccountIdentity) => path.join(home, '.lectern', 'accounts', 'agy', slotName(accountKey(identity)));
  const keep = (identity: AccountIdentity, text: string) => {
    mkdirSync(slot(identity), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(slot(identity), 'kc-antigravity'), `${text}\n`, { mode: 0o600 });
  };
  return { root, home, ops: new AccountOps(transport as never, { codex: 'codex', agy: 'agy' }), items, setItem, argv, slot, keep,
    cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
const carol: AccountIdentity = { cli: 'agy', email: 'carol@example.com' }, dave: AccountIdentity = { cli: 'agy', email: 'dave@example.com' };
const local = { kind: 'local' as const };

test('keychain values go back through `security -i` only, never in a process\'s arguments, checked by reading them back', { skip: !posix && 'POSIX only' }, async () => {
  const box = setup();
  try {
    const carolValue = value('carol'), daveValue = value('dave');
    box.setItem('antigravity', carolValue);
    const status = await box.ops.status(local, 'agy');
    assert.deepEqual([status.system, status.items], ['Darwin', ['kc-antigravity']]);
    // Switching away: the item stays (its value replaced next, in place); its value is kept in carol's slot.
    assert.deepEqual(await box.ops.stash(local, carol, 'switch', slotName(accountKey(dave))), { ok: true, moved: true });
    assert.equal(readFileSync(path.join(box.slot(carol), 'kc-antigravity'), 'utf8').trim(), carolValue);
    box.keep(dave, daveValue);
    assert.deepEqual(await box.ops.place(local, 'agy', slotName(accountKey(dave))), { ok: true });
    assert.equal(box.items()['gemini\tantigravity'], daveValue);
    assert.equal(existsSync(path.join(box.slot(dave), 'kc-antigravity')), false, 'moved, not copied');
    const runs = box.argv().trim().split('\n').map(line => JSON.parse(line) as string[]);
    assert.ok(runs.some(args => args.join(' ') === '-i'), 'written through security -i');
    for (const args of runs) for (const secret of [carolValue, daveValue, carolValue.slice(18, 60), daveValue.slice(18, 60)])
      assert.ok(!args.join(' ').includes(secret), `a value in security's arguments: ${JSON.stringify(args).slice(0, 80)}`);
  } finally { box.cleanup(); }
});

test('a keychain value that cannot be written back safely is never replaced or deleted', { skip: !posix && 'POSIX only' }, async () => {
  const box = setup();
  try {
    box.setItem('antigravity', value('carol'));
    // Too long for one line of security -i: refused, the item and the kept value left as they were.
    box.keep(dave, `go-keyring-base64:${'A'.repeat(5000)}`);
    const placed = await box.ops.place(local, 'agy', slotName(accountKey(dave)));
    assert.equal(placed.error, 'keychain');
    assert.equal(box.items()['gemini\tantigravity'], value('carol'));
    assert.ok(existsSync(path.join(box.slot(dave), 'kc-antigravity')), 'dave\'s value is still kept');
    // Signing out for a new sign-in with a value that needs quoting: nothing deleted, nothing left half done.
    box.setItem('antigravity', '{"token":"has quotes"}');
    const stashed = await box.ops.stash(local, carol, 'login');
    assert.deepEqual([stashed.ok, stashed.error], [false, 'keychain-value']);
    assert.equal(box.items()['gemini\tantigravity'], '{"token":"has quotes"}');
    assert.equal(existsSync(path.join(box.slot(carol), 'kc-antigravity')), false, 'no second copy kept');
    assert.equal(existsSync(path.join(box.home, '.lectern', 'accounts', 'agy', '.pending')), false);
    // A value that can go back: signing out deletes the item, its value kept in the slot.
    box.setItem('antigravity', value('carol'));
    assert.deepEqual(await box.ops.stash(local, carol, 'login'), { ok: true, moved: true });
    assert.equal(box.items()['gemini\tantigravity'], undefined);
    assert.equal(readFileSync(path.join(box.slot(carol), 'kc-antigravity'), 'utf8').trim(), value('carol'));
  } finally { box.cleanup(); }
});

test('macOS keychain switching moves agy\'s unified-session marker alongside keychain items', { skip: !posix && 'POSIX only' }, async () => {
  const box = setup();
  try {
    const marker = path.join(box.home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token-unified-session');
    mkdirSync(path.dirname(marker), { recursive: true });
    box.setItem('antigravity-unified', value('carol-u'));
    writeFileSync(marker, '', { mode: 0o600 });
    assert.deepEqual(await box.ops.stash(local, carol, 'switch', slotName(accountKey(dave))), { ok: true, moved: true });
    assert.equal(existsSync(marker), false, 'unified marker moved into carol\'s slot');
    assert.equal(existsSync(path.join(box.slot(carol), 'token-unified-session')), true);
    // Place legacy dave (no marker): disk stays marker-free
    box.keep(dave, value('dave-legacy'));
    assert.deepEqual(await box.ops.place(local, 'agy', slotName(accountKey(dave))), { ok: true });
    assert.equal(existsSync(marker), false);
    // Switch back to unified carol: marker is restored on disk alongside kc-antigravity-unified
    assert.equal((await box.ops.stash(local, dave, 'switch', slotName(accountKey(carol)))).ok, true);
    assert.equal((await box.ops.place(local, 'agy', slotName(accountKey(carol)))).ok, true);
    assert.equal(existsSync(marker), true);
    assert.equal(box.items()['gemini\tantigravity-unified'], value('carol-u'));
  } finally { box.cleanup(); }
});
