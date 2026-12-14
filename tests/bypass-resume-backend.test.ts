import { fixtureClaudeConfig } from './helpers/claude-config';
import { isolateTmux } from './helpers/private-tmux';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Backend, quoteShell, runCommand } from '../src/backend';
import type { Workspace } from '../src/shared/types';
import { t as translate } from '../src/shared/i18n';

// Resuming with full access (claude --dangerously-skip-permissions) against a stand-in for Claude Code
// that shows the screens 2.1.337 showed in the matrix sandbox (tests/fixtures/bypass-2.1.337/):
// the refusal as root, the mode turned off by settings, the mode on, and the first-use consent,
// which the folder-trust driver answers (both ways) from the backend's own observation.
const fixture = (name: string) => readFile(new URL(`./fixtures/bypass-2.1.337/${name}.txt`, import.meta.url), 'utf8');

const cli = `import fs from 'node:fs';
const dir = process.env.BYPASS_FIXTURE_DIR, mode = fs.readFileSync(dir + '/mode', 'utf8').trim();
fs.appendFileSync(dir + '/argv', JSON.stringify(process.argv.slice(2)) + '\\n');
const screen = name => fs.readFileSync(dir + '/' + name + '.txt', 'utf8');
const draw = text => process.stdout.write('\\x1b[2J\\x1b[H' + text.replace(/\\n/g, '\\r\\n'));
if (mode === 'root') { console.error(screen('root').trim()); process.exit(1); }
if (mode === 'silent') process.exit(1);
if (mode !== 'consent') { draw(screen(mode)); setInterval(() => {}, 10000); }
else {
  let accept = false;
  const consent = () => accept ? screen('consent').replace('  ❯ No, exit\\n    Yes, I accept', '    No, exit\\n  ❯ Yes, I accept') : screen('consent');
  draw(consent());
  process.stdin.setRawMode(true); process.stdin.resume();
  process.stdin.on('data', data => {
    const key = data.toString();
    if (key === '\\x1b[B' || key === '\\x1bOB') { accept = true; draw(consent()); }
    else if (key === '\\x1b[A' || key === '\\x1bOA') { accept = false; draw(consent()); }
    else if (key === '\\r' && accept) { draw(screen('bypass-mode')); fs.writeFileSync(dir + '/accepted', ''); }
    else if (key === '\\r' || key === '\\x1b') process.exit(key === '\\r' ? 1 : 0);
  });
}`;

test('resuming with full access: the flag, a refusal as root, the mode turned off, the consent answered both ways', { skip: process.platform === 'win32', timeout: 60_000 }, async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'lectern-bypass-')));
  const config = join(dir, 'config'), fixtures = join(dir, 'fixtures');
  const target: Workspace = { id: 'bypass-test', name: 'Bypass', kind: 'local', cwd: dir };
  fixtureClaudeConfig(config);
  process.env.BYPASS_FIXTURE_DIR = fixtures;
  // The tmux server (and every pane) takes this process's environment: no IS_SANDBOX from outside.
  const sandboxed = process.env.IS_SANDBOX;
  delete process.env.IS_SANDBOX;
  const script = join(dir, 'cli.mjs'), socket = 'bypass-' + randomUUID().slice(0, 8);
  const privateServer = isolateTmux(socket);
  const backend = new Backend({ tmuxSocket: socket, claudeCommand: process.execPath, claudeArgs: [script] });
  const tmux = async (...args: string[]) => (await runCommand(target, ['tmux', ...privateServer.args(...args)].map(quoteShell).join(' '))).stdout.toString().trim();
  const panes = () => tmux('list-panes', '-a', '-F', '#{pane_id}').catch(() => '');
  const mode = (name: string) => writeFile(join(fixtures, 'mode'), name);
  const starts = async () => (await readFile(join(fixtures, 'argv'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]);
  /** The arguments of the next start: a usual resume returns before the process has begun. */
  const argv = async (seen: number) => {
    for (let n = 0; n < 100; n++) { const all = await starts(); if (all.length > seen) return all.at(-1)!; await new Promise(resolve => setTimeout(resolve, 50)); }
    assert.fail('Claude Code was started');
  };
  const close = async (paneId?: string) => { if (paneId) await tmux('kill-pane', '-t', paneId); };
  try {
    try { await runCommand(target, 'command -v tmux'); } catch { t.skip('tmux unavailable'); return; }
    await mkdir(fixtures, { recursive: true });
    for (const name of ['consent', 'root', 'disabled', 'bypass-mode']) await writeFile(join(fixtures, `${name}.txt`), await fixture(name));
    await writeFile(script, cli);
    // A saved conversation, as Claude Code writes it.
    const id = randomUUID(), project = join(config, 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));
    await mkdir(project, { recursive: true });
    await writeFile(join(project, `${id}.jsonl`), JSON.stringify({ type: 'user', sessionId: id, cwd: dir, uuid: randomUUID(), message: { role: 'user', content: 'keep this' } }) + '\n');

    // As root: one line, then it exits. The pane, kept to read that line, goes; the conversation stays saved.
    await mode('root');
    let seen = (await starts()).length;
    await assert.rejects(backend.resumeSession(target, id, undefined, { bypass: true }), error => (error as Error).message === translate('backend.bypassRoot'));
    assert.deepEqual((await argv(seen)).slice(-3), ['--dangerously-skip-permissions', '--resume', id]);
    assert.equal(await panes(), '', 'no pane is left behind');
    assert.equal((await backend.discover(target)).sessions.find(session => session.id === id)?.paneId, undefined);
    if (process.getuid?.() === 0) {
      // Nothing left on the screen (its exit can clear the line): as root without IS_SANDBOX=1 it is still
      // the refusal; with it, only an exit.
      await mode('silent');
      await assert.rejects(backend.resumeSession(target, id, undefined, { bypass: true }), error => (error as Error).message === translate('backend.bypassRoot'));
      await tmux('new-session', '-d', '-s', 'keep-env', 'sleep 60');
      await tmux('set-environment', '-g', 'IS_SANDBOX', '1');
      await assert.rejects(backend.resumeSession(target, id, undefined, { bypass: true }),
        error => (error as Error).message === translate('backend.bypassExited', { detail: '' }).trimEnd());
      await tmux('set-environment', '-gu', 'IS_SANDBOX');
      await tmux('kill-session', '-t', 'keep-env');
      assert.equal(await panes(), '');
    }

    // Turned off by settings: it runs in auto mode, and the resume says so.
    await mode('disabled');
    const disabled = await backend.resumeSession(target, id, undefined, { bypass: true });
    assert.deepEqual(disabled.bypassUnavailable, { mode: 'auto', notice: 'Bypass permissions mode was disabled by settings' });
    assert.equal(await tmux('show-options', '-wv', '-t', disabled.paneId!, 'remain-on-exit'), 'off', 'the pane goes with its process again');
    await close(disabled.paneId);

    // On: nothing to tell. A usual resume passes no flag.
    await mode('bypass-mode');
    const on = await backend.resumeSession(target, id, undefined, { bypass: true });
    assert.equal(on.bypassUnavailable, undefined);
    await close(on.paneId);
    seen = (await starts()).length;
    const usual = await backend.resumeSession(target, id);
    assert.ok(!(await argv(seen)).includes('--dangerously-skip-permissions'));
    await close(usual.paneId);

    // The first use asks for consent: the resume returns with it on the screen, as a folder-trust-like
    // prompt the card answers. Accepting goes on in the mode.
    const consent = async () => {
      const resumed = await backend.resumeSession(target, id, undefined, { bypass: true });
      assert.equal(resumed.bypassUnavailable, undefined, 'nothing to tell before the consent is answered');
      for (let n = 0; n < 40; n++) {
        const prompt = (await backend.readSession(target, id)).directoryTrust;
        if (prompt) return { resumed, prompt };
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.fail('the consent shows as a prompt');
    };
    await mode('consent');
    let { resumed, prompt } = await consent();
    assert.equal(prompt.kind, 'bypass');
    assert.equal(prompt.cwd, '');
    assert.deepEqual([prompt.acceptLabel, prompt.cancelLabel, prompt.cancelDecision], ['Yes, I accept', 'No, exit', 'exit']);
    assert.deepEqual(await backend.respondDirectoryTrust(target, id, prompt.token, 'trust'), { decision: 'trust', sessionId: id, paneId: resumed.paneId, closed: true });
    await readFile(join(fixtures, 'accepted'));
    assert.match((await backend.readSession(target, id)).screen, /bypass permissions on/);
    assert.equal((await backend.readSession(target, id)).directoryTrust, undefined);
    await close(resumed.paneId);

    // Declining ends Claude Code: the pane goes (no longer kept once the consent showed), the conversation stays saved.
    ({ resumed, prompt } = await consent());
    assert.deepEqual(await backend.respondDirectoryTrust(target, id, prompt.token, 'exit'), { decision: 'exit', sessionId: id, paneId: resumed.paneId, closed: true });
    assert.equal(await panes(), '');
    assert.equal((await backend.discover(target)).sessions.find(session => session.id === id)?.paneId, undefined);
  } finally {
    await backend.dispose();
    privateServer.cleanup();
    delete process.env.BYPASS_FIXTURE_DIR;
    if (sandboxed !== undefined) process.env.IS_SANDBOX = sandboxed;
    await rm(dir, { recursive: true, force: true });
  }
});

// A new chat with full access (the draft's 「完全放行启动」): the same start as a resume's, with --session-id, and its
// refusal and other mode told as a new chat's.
test('a new chat with full access: the flag with the model, a refusal as root, the mode turned off, the consent', { skip: process.platform === 'win32', timeout: 60_000 }, async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'lectern-bypass-new-')));
  const config = join(dir, 'config'), fixtures = join(dir, 'fixtures');
  const target: Workspace = { id: 'bypass-new-test', name: 'Bypass new', kind: 'local', cwd: dir };
  fixtureClaudeConfig(config);
  process.env.BYPASS_FIXTURE_DIR = fixtures;
  const sandboxed = process.env.IS_SANDBOX;
  delete process.env.IS_SANDBOX;
  const script = join(dir, 'cli.mjs'), socket = 'bypass-new-' + randomUUID().slice(0, 8);
  const privateServer = isolateTmux(socket);
  const backend = new Backend({ tmuxSocket: socket, claudeCommand: process.execPath, claudeArgs: [script] });
  const tmux = async (...args: string[]) => (await runCommand(target, ['tmux', ...privateServer.args(...args)].map(quoteShell).join(' '))).stdout.toString().trim();
  const panes = () => tmux('list-panes', '-a', '-F', '#{pane_id}').catch(() => '');
  const mode = (name: string) => writeFile(join(fixtures, 'mode'), name);
  const starts = async () => (await readFile(join(fixtures, 'argv'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]);
  const close = async (paneId?: string) => { if (paneId) await tmux('kill-pane', '-t', paneId); };
  try {
    try { await runCommand(target, 'command -v tmux'); } catch { t.skip('tmux unavailable'); return; }
    // Claude Code's config folder exists (the trust driver reads its keybindings.json there, or its absence).
    await mkdir(config, { recursive: true });
    await mkdir(fixtures, { recursive: true });
    for (const name of ['consent', 'root', 'disabled', 'bypass-mode']) await writeFile(join(fixtures, `${name}.txt`), await fixture(name));
    await writeFile(script, cli);

    // As root: refused, the error a new chat's (nothing started), no pane left.
    await mode('root');
    const refused = randomUUID();
    await assert.rejects(backend.createSession(target, { effort: 'high' }, null, { id: refused, nonce: 'a'.repeat(32) }, true),
      error => (error as Error).message === translate('backend.bypassRootNew'));
    const first = (await starts()).at(-1)!;
    assert.deepEqual(first.slice(-5), ['--effort', 'high', '--dangerously-skip-permissions', '--session-id', refused], 'the model and effort, then full access');
    assert.equal(await panes(), '', 'no pane is left behind');

    // Turned off by settings: another mode, told.
    await mode('disabled');
    const disabled = await backend.createSession(target, {}, null, { id: randomUUID(), nonce: 'b'.repeat(32) }, true);
    assert.deepEqual(disabled.bypassUnavailable, { mode: 'auto', notice: 'Bypass permissions mode was disabled by settings' });
    assert.equal(await tmux('show-options', '-wv', '-t', disabled.paneId!, 'remain-on-exit'), 'off');
    await close(disabled.paneId);

    // On: nothing to tell; a usual new chat passes no flag.
    await mode('bypass-mode');
    const on = await backend.createSession(target, {}, null, { id: randomUUID(), nonce: 'c'.repeat(32) }, true);
    assert.equal(on.bypassUnavailable, undefined);
    assert.ok((await starts()).at(-1)!.includes('--dangerously-skip-permissions'));
    await close(on.paneId);
    const usual = await backend.createSession(target, {}, null, { id: randomUUID(), nonce: 'd'.repeat(32) });
    for (let n = 0; n < 100 && (await starts()).length < 4; n++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(!(await starts()).at(-1)!.includes('--dangerously-skip-permissions'));
    await close(usual.paneId);

    // The first use asks for consent: the start returns with it on the screen, a prompt for the card.
    await mode('consent');
    const id = randomUUID();
    const asked = await backend.createSession(target, {}, null, { id, nonce: 'e'.repeat(32) }, true);
    assert.equal(asked.bypassUnavailable, undefined);
    let prompt;
    for (let n = 0; n < 40 && !prompt; n++) { prompt = (await backend.readSession(target, id)).directoryTrust; if (!prompt) await new Promise(resolve => setTimeout(resolve, 50)); }
    assert.equal(prompt?.kind, 'bypass');
    assert.deepEqual(await backend.respondDirectoryTrust(target, id, prompt!.token, 'exit'), { decision: 'exit', sessionId: id, paneId: asked.paneId, closed: true });
    assert.equal(await panes(), '');
  } finally {
    await backend.dispose();
    privateServer.cleanup();
    delete process.env.BYPASS_FIXTURE_DIR;
    if (sandboxed !== undefined) process.env.IS_SANDBOX = sandboxed;
    await rm(dir, { recursive: true, force: true });
  }
});
