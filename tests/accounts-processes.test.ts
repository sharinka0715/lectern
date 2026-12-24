// The account switch's check for other processes of the CLI (account-scripts.ts accountScanScript, accounts.ts
// parseProcesses): stand-in processes whose command lines look like a terminal's Codex, its background app-server,
// an editor's extension, Antigravity CLI, its remote-control daemon and the desktop app, found with their PIDs and
// kinds; the scan's own commands are not. The machine's other processes may be listed too: only ours are asserted.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Transport } from '../src/backend/transport';
import { AccountOps, parseProcesses, processKind } from '../src/backend/accounts';
import { credentialStampScript, elapsedSeconds, parseCredentialStamp } from '../src/backend/account-scripts';

const posix = process.platform !== 'win32';

test('process kinds from command lines', () => {
  assert.equal(processKind('codex', '/usr/local/bin/codex --model gpt-6'), 'terminal');
  assert.equal(processKind('codex', '~/.codex/packages/app-server-daemon/releases/0.177.4/bin/codex app-server --listen unix:// --managed-daemon'), 'daemon');
  assert.equal(processKind('codex', '/x/codex app-server daemon pid-update-loop'), 'daemon');
  assert.equal(processKind('codex', '~/.vscode/extensions/openai.chatgpt-26.1209.1/bin/macos-aarch64/codex app-server'), 'editor');
  assert.equal(processKind('codex', '/opt/codex app-server --listen unix:///tmp/x.sock'), 'app-server');
  assert.equal(processKind('codex', '/Applications/Codex.app/Contents/MacOS/Codex'), 'desktop');
  assert.equal(processKind('agy', '/home/u/.local/bin/agy --model x'), 'terminal');
  assert.equal(processKind('agy', 'agy remote-control start'), 'remote-control');
  assert.equal(processKind('agy', 'agy acp'), 'acp');
  assert.equal(processKind('agy', '/Applications/Antigravity.app/Contents/MacOS/Electron'), 'desktop');
  assert.equal(processKind('agy', '/usr/share/antigravity/antigravity --no-sandbox'), 'desktop');
  assert.equal(elapsedSeconds('1-02:03:04'), 93784);
  assert.equal(elapsedSeconds('03:04'), 184);
});

test('an npm launcher and its native child are one terminal Codex; the home folder is written ~', () => {
  const reply = ['lectern-accounts 1', 'home=/home/u', 'proc=10\t1\t05:00\tnode /home/u/.nvm/bin/codex', 'proc=11\t10\t04:59\t/home/u/.nvm/lib/codex/codex',
    'proc=12\t11\t04:58\t/home/u/.codex/packages/codex app-server --managed-daemon', 'end'].join('\n');
  const found = parseProcesses('codex', reply, Date.UTC(2026, 0, 1));
  assert.deepEqual(found.map(item => [item.pid, item.kind, item.command]), [[10, 'terminal', 'node ~/.nvm/bin/codex'], [12, 'daemon', '~/.codex/packages/codex app-server --managed-daemon']]);
  assert.equal(found[0]!.started, new Date(Date.UTC(2026, 0, 1) - 300_000).toISOString());
});

test('stand-in Codex and Antigravity processes are found, with their kinds', { skip: !posix && 'POSIX only' }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lectern-acct-procs-'));
  const script = path.join(dir, 'wait.js');
  writeFileSync(script, 'setTimeout(() => {}, 120000);\n');
  const children: ChildProcess[] = [];
  const start = (argv0: string, ...args: string[]) => {
    const child = spawn(process.execPath, [script, ...args], { argv0, stdio: 'ignore' });
    children.push(child);
    return child.pid!;
  };
  try {
    const terminal = start(path.join(dir, 'codex'), '--model', 'gpt-fake');
    const daemon = start(path.join(dir, 'codex'), 'app-server', '--listen', 'unix://', '--managed-daemon');
    const editor = start(path.join(dir, '.vscode', 'extensions', 'openai.chatgpt-1', 'bin', 'codex'), 'app-server');
    const agy = start(path.join(dir, 'agy'), '--model', 'fake');
    const remote = start('agy', 'remote-control', 'start');
    await new Promise(resolve => setTimeout(resolve, 300));
    const ops = new AccountOps(new Transport(), { codex: 'codex', agy: 'agy' });
    const codex = await ops.scan({ kind: 'local' }, 'codex'), anti = await ops.scan({ kind: 'local' }, 'agy');
    const kind = (list: typeof codex, pid: number) => list.find(item => item.pid === pid)?.kind;
    assert.deepEqual([kind(codex, terminal), kind(codex, daemon), kind(codex, editor)], ['terminal', 'daemon', 'editor']);
    assert.deepEqual([kind(anti, agy), kind(anti, remote)], ['terminal', 'remote-control']);
    assert.equal(kind(codex, agy), undefined, 'each CLI lists its own');
    assert.ok(codex.find(item => item.pid === daemon)!.command.includes('app-server --listen unix:// --managed-daemon'));
    assert.ok(codex.every(item => !/ps -A -ww|LC_ALL=C awk/.test(item.command)), 'not the scan itself');
    assert.ok(Date.parse(codex.find(item => item.pid === terminal)!.started!) <= Date.now());
  } finally {
    for (const child of children) child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the sign-in file\'s fingerprint the polls read: inode, size and mtime, or absent', { skip: !posix && 'POSIX only' }, async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'lectern-acct-stamp-'));
  const stamp = (cli: 'codex' | 'agy', env: Record<string, string> = {}) => new Promise<string>((resolve, reject) =>
    execFile('/bin/sh', ['-c', credentialStampScript(cli)], { env: { PATH: '/usr/bin:/bin', HOME: home, ...env } }, (error, stdout) => error ? reject(error) : resolve(stdout)));
  const expected = (file: string) => { const st = statSync(file); return `${st.ino}:${st.size}:${Math.floor(st.mtimeMs / 1000)}`; };
  try {
    assert.equal(parseCredentialStamp(await stamp('agy')), 'absent');
    const token = path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
    mkdirSync(path.dirname(token), { recursive: true });
    writeFileSync(token, '{"token":{}}');
    assert.equal(parseCredentialStamp(await stamp('agy')), expected(token));
    writeFileSync(token, '{"token":{"refresh_token":"another"}}');
    assert.equal(parseCredentialStamp(await stamp('agy')), expected(token), 'a new sign-in changes it');
    const marker = path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token-unified-session');
    const unified = path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token-unified');
    writeFileSync(marker, '');
    assert.equal(parseCredentialStamp(await stamp('agy')), 'u:absent');
    writeFileSync(unified, '{"token":{"refresh_token":"u1"}}');
    assert.equal(parseCredentialStamp(await stamp('agy')), `u:${expected(unified)}`);
    const codexHome = path.join(home, 'codex');
    mkdirSync(codexHome);
    writeFileSync(path.join(codexHome, 'auth.json'), '{}');
    assert.equal(parseCredentialStamp(await stamp('codex', { CODEX_HOME: codexHome })), expected(path.join(codexHome, 'auth.json')));
    assert.equal(parseCredentialStamp(await stamp('codex')), 'absent', '~/.codex without CODEX_HOME');
  } finally { rmSync(home, { recursive: true, force: true }); }
});
