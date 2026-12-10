// node scripts/cc-matrix/probe-rewind-list.mjs [--versions a,b] [--output dir]
// Which rows Claude Code's /rewind list shows after the things a conversation in Lectern goes through:
// plain prompts, a /btw side question (and one forked into the chat), a prompt typed while a tool runs
// (absorbed at the tool boundary), one queued behind a plain reply, a bash-mode command, a pasted long
// text. Writes <output>/<version>.txt: the native list (every row, scrolled), the transcript's user and
// attachment rows (structure and the fixture's own texts only) and the transcript file for replay.
import crypto from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureVersion } from './install.mjs';
import { resolveVersions } from './versions.mjs';
import { startFakeApi } from './fake-api.mjs';
import { createSandbox } from './sandbox.mjs';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const output = path.resolve(option('--output') ?? path.join('test-results', 'cc-rewind-list'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const { versions } = await resolveVersions({ list: option('--versions') });
const settings = JSON.stringify({ promptSuggestionEnabled: false, permissions: { defaultMode: 'auto' } });

async function transcript(config) {
  const projects = path.join(config, 'projects');
  for (const dir of await readdir(projects).catch(() => [])) for (const name of await readdir(path.join(projects, dir)))
    if (name.endsWith('.jsonl')) return path.join(projects, dir, name);
}

await mkdir(output, { recursive: true });
for (const version of versions) {
  const binary = await ensureVersion(version, { log: line => console.log(line) });
  const api = await startFakeApi({});
  for (const n of [1, 2, 4, 5, 6, 8, 9]) api.script(`rw${n}`, () => ({ text: `Reply ${n}.` }));
  // A tool that runs a few seconds: a prompt typed meanwhile is absorbed at the tool boundary.
  api.script('rw3', ({ step }) => step === 0 ? { blocks: [{ type: 'tool_use', name: 'Bash', input: { command: 'sleep 4', description: 'Wait' } }] } : { text: 'Reply 3.' });
  api.script('rw7', () => ({ text: 'Reply 7.', gate: 'rw7' }));
  for (const n of ['c', 'm', 't', 'g']) api.script(`rw${n}`, () => ({ text: `Reply ${n.toUpperCase()}.` }));
  api.script('rwi', () => ({ text: 'Never shown.', gate: 'rwi' }));
  api.script('rwb', ({ step }) => step === 0 ? { blocks: [{ type: 'tool_use', name: 'Bash', input: { command: 'sleep 2; echo done', description: 'Background', run_in_background: true } }] } : { text: 'Started in the background.' });
  const sandbox = await createSandbox({ version, binary, api, label: `${version}-rewind-list` });
  const lines = [];
  const note = (label, value) => lines.push(`>>>>> ${label}\n${typeof value === 'string' ? value : JSON.stringify(value, null, 1)}`);
  try {
    const quote = arg => `'${arg.replaceAll("'", "'\\''")}'`;
    const command = 'exec ' + [path.join(sandbox.home, '.local', 'bin', 'claude'), '--settings', settings, '--session-id', crypto.randomUUID()].map(quote).join(' ');
    sandbox.tmux('new-session', '-d', '-s', 'lectern-rw', '-x', '120', '-y', '60', '-c', sandbox.work, ...Object.entries(sandbox.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), command);
    const pane = sandbox.tmux('list-panes', '-t', 'lectern-rw', '-F', '#{pane_id}').trim();
    const keys = (...k) => sandbox.tmux('send-keys', '-t', pane, ...k);
    const screen = () => sandbox.capture(pane);
    const until = async (test, ms = 30_000) => { for (const end = Date.now() + ms; Date.now() < end; await delay(150)) if (test(screen())) return true; note('timeout', screen()); return false; };
    const idle = () => until(s => /^❯\s*$/m.test(s) && !/esc to interrupt/.test(s));
    const send = async (text, reply) => { keys('-l', text); await delay(400); keys('Enter'); if (reply) { await until(s => s.includes(reply)); await delay(600); await idle(); } };
    const btw = async question => { keys('-l', `/btw ${question}`); await delay(500); keys('Enter'); await until(s => /esc to close/i.test(s) && !/Answering…/.test(s)); await delay(400); };
    await idle();
    await send('First prompt ccm:rw1', 'Reply 1.');
    await btw('a quick side question'); keys('Escape'); await delay(500); await idle();
    await send('Second prompt ccm:rw2', 'Reply 2.');
    await send('Third prompt runs a tool ccm:rw3');
    await until(s => /sleep 4|Wait/.test(s));
    await send('Typed while the tool runs ccm:rw4');
    await until(s => s.includes('Reply 4.') || s.includes('Reply 3.'), 40_000); await delay(1500); await idle();
    keys('-l', '!'); await delay(300); keys('-l', 'echo bang'); await delay(300); keys('Enter'); await until(s => /^\s*bang\s*$/m.test(s) || /⎿\s+bang/.test(s)); await delay(500); await idle();
    await send('Fifth prompt ccm:rw5', 'Reply 5.');
    sandbox.tmux('set-buffer', Array.from({ length: 30 }, (_, i) => `pasted line ${i + 1}`).join('\n'));
    sandbox.tmux('paste-buffer', '-p', '-t', pane); await delay(600); note('pasted draft', screen().split('\n').filter(l => /Pasted|pasted line/.test(l)).join('\n'));
    await send(' ccm:rw6', 'Reply 6.');
    await send('Gated prompt ccm:rw7'); await until(s => /esc to interrupt/.test(s));
    await send('Queued behind a reply ccm:rw8'); await delay(800); api.release('rw7');
    await until(s => s.includes('Reply 8.'), 40_000); await delay(800); await idle();
    await btw('fork me please'); keys('f'); await delay(2500); await idle();
    await mkdir(path.join(sandbox.work, '.claude', 'commands'), { recursive: true });
    await writeFile(path.join(sandbox.work, '.claude', 'commands', 'greet.md'), 'Say hello to $ARGUMENTS ccm:rwc\n');
    await send('/greet world', 'Reply C.');
    await send('Interrupted prompt ccm:rwi'); await until(s => /esc to interrupt/.test(s)); await delay(500); keys('Escape'); await delay(1500); await idle(); api.release('rwi');
    await send('Start background work ccm:rwb', 'Started in the background.'); await delay(6000); await idle(); await delay(2000); await idle();
    keys('-l', 'Line one ccm:rwm'); keys('C-j'); keys('-l', 'Line two'); await delay(400); keys('Enter'); await until(s => s.includes('Reply M.')); await delay(600); await idle();
    sandbox.tmux('set-buffer', 'def f():\n\treturn 1  # ccm:rwt'); sandbox.tmux('paste-buffer', '-p', '-t', pane); await delay(600); keys('Enter'); await until(s => s.includes('Reply T.')); await delay(600); await idle();
    await writeFile(path.join(sandbox.work, 'pic.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
    sandbox.tmux('set-buffer', path.join(sandbox.work, 'pic.png')); sandbox.tmux('paste-buffer', '-p', '-t', pane); await delay(800);
    note('image draft', screen().split('\n').slice(-8).join('\n')); keys('-l', ' describe ccm:rwg'); await delay(300); keys('Enter'); await until(s => s.includes('Reply G.')); await delay(600); await idle();
    await send('Last prompt ccm:rw9', 'Reply 9.');
    keys('-l', '/rewind'); await delay(600); keys('Enter'); await until(s => /\(current\)/.test(s));
    note('native list (bottom)', screen());
    for (let i = 0; i < 4; i++) { for (let k = 0; k < 4; k++) keys('Up'); await delay(400); note(`native list after ${4 * (i + 1)} Up`, screen()); }
    keys('Escape'); await delay(500); keys('Escape'); await delay(500);
    const file = await transcript(sandbox.env.CLAUDE_CONFIG_DIR);
    if (file) {
      await copyFile(file, path.join(output, `${version}.jsonl`));
      const rows = (await readFile(file, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line))
        .filter(r => ['user', 'attachment', 'system', 'queue-operation'].includes(r.type))
        .map(r => ({ type: r.type, subtype: r.subtype, uuid: r.uuid?.slice(0, 8), parent: r.parentUuid?.slice(0, 8), meta: r.isMeta,
          att: r.attachment?.type, mode: r.attachment?.commandMode, op: r.operation,
          text: JSON.stringify(r.message?.content ?? r.attachment?.prompt ?? r.content ?? '').slice(0, 90) }));
      note('transcript rows', rows.map(r => JSON.stringify(r)).join('\n'));
    }
  } finally {
    await writeFile(path.join(output, `${version}.txt`), lines.join('\n').replaceAll(sandbox.root, '/tmp/ccm-sandbox'));
    await sandbox.close(); await api.close();
  }
  console.log(`${version}: → ${output}`);
}
