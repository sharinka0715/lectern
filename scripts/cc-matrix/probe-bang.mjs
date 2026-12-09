// node scripts/cc-matrix/probe-bang.mjs [--versions a,b] [--output dir]
// What Claude Code does with a bash-mode command (`!cmd`): its records, its screen and its session
// record (sessions/<pid>.json: status) while the command runs and after it ends; an interrupted one
// (Esc, then Ctrl+C); coloured output and stderr; long output; one typed while Claude replies; several
// in a row; one followed by a prompt (what the model is sent); a two-line one; one pasted whole (as
// Lectern sends a short line). Writes <output>/<version>.txt (screens, statuses, record shapes with
// the fixture's own texts only) and <version>.jsonl (the transcript, for fixtures).
import crypto from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureVersion } from './install.mjs';
import { resolveVersions } from './versions.mjs';
import { startFakeApi } from './fake-api.mjs';
import { createSandbox } from './sandbox.mjs';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const output = path.resolve(option('--output') ?? path.join('test-results', 'cc-bang'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const { versions } = await resolveVersions({ list: option('--versions') });
const settings = JSON.stringify({ promptSuggestionEnabled: false, permissions: { defaultMode: 'auto' } });
const started = Date.now();
const log = line => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${line}`);

async function transcript(config) {
  const projects = path.join(config, 'projects');
  for (const dir of await readdir(projects).catch(() => [])) for (const name of await readdir(path.join(projects, dir)))
    if (name.endsWith('.jsonl')) return path.join(projects, dir, name);
}
async function sessionRecords(config) {
  const dir = path.join(config, 'sessions');
  const names = await readdir(dir).catch(() => []);
  return Promise.all(names.filter(name => name.endsWith('.json')).map(name => readFile(path.join(dir, name), 'utf8').catch(() => '')));
}
const shape = r => ({ type: r.type, subtype: r.subtype, uuid: r.uuid?.slice(0, 8), parent: r.parentUuid?.slice(0, 8), meta: r.isMeta,
  origin: r.origin && JSON.stringify(r.origin), att: r.attachment?.type, mode: r.attachment?.commandMode, op: r.operation,
  vto: r.isVisibleInTranscriptOnly, keys: Object.keys(r).filter(k => !['type', 'uuid', 'parentUuid', 'message', 'sessionId', 'cwd', 'version', 'gitBranch', 'timestamp', 'userType', 'isSidechain', 'entrypoint'].includes(k)).join(','),
  text: JSON.stringify(r.message?.content ?? r.attachment?.prompt ?? r.content ?? '').slice(0, 400) });

await mkdir(output, { recursive: true });
for (const version of versions) {
  const binary = await ensureVersion(version, { log });
  const api = await startFakeApi({});
  const seen = {};
  api.script('bg1', () => ({ text: 'Gated reply.', gate: 'bg1' }));
  api.script('bx1', () => ({ text: 'Answer to the command.', gate: 'bx1' }));
  api.script('af1', ({ messages }) => { seen.af1 = messages.slice(-3); return { text: 'Reply after bang.' }; });
  api.script('af2', ({ messages }) => { seen.af2 = messages.slice(-3); return { text: 'Reply after two.' }; });
  const sandbox = await createSandbox({ version, binary, api, label: `${version}-bang` });
  const lines = [];
  const note = (label, value) => lines.push(`>>>>> ${label}\n${typeof value === 'string' ? value : JSON.stringify(value, null, 1)}`);
  try {
    const quote = arg => `'${arg.replaceAll("'", "'\\''")}'`;
    const command = 'exec ' + [path.join(sandbox.home, '.local', 'bin', 'claude'), '--settings', settings, '--session-id', crypto.randomUUID()].map(quote).join(' ');
    sandbox.tmux('new-session', '-d', '-s', 'lectern-bang', '-x', '120', '-y', '40', '-c', sandbox.work, ...Object.entries(sandbox.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), command);
    const pane = sandbox.tmux('list-panes', '-t', 'lectern-bang', '-F', '#{pane_id}').trim();
    const keys = (...k) => sandbox.tmux('send-keys', '-t', pane, ...k);
    const screen = () => sandbox.capture(pane);
    const styled = () => sandbox.tmux('capture-pane', '-p', '-e', '-t', pane);
    const tail = (s, n = 14) => s.replace(/\s+$/u, '').split('\n').slice(-n).join('\n');
    const status = async () => (await sessionRecords(sandbox.env.CLAUDE_CONFIG_DIR)).map(text => { try { const r = JSON.parse(text); return `${r.status}${r.waitingFor ? `(${r.waitingFor})` : ''}`; } catch { return 'torn'; } }).join(',');
    const until = async (test, ms = 30_000) => { for (const end = Date.now() + ms; Date.now() < end; await delay(150)) if (test(screen())) return true; note('timeout', screen()); return false; };
    const idle = () => until(s => /^❯\s*$/m.test(s) && !/esc to interrupt/i.test(s));
    let fileRows = 0;
    const newRecords = async label => {
      const file = await transcript(sandbox.env.CLAUDE_CONFIG_DIR);
      if (!file) return note(`${label}: records`, '(no transcript yet)');
      const rows = (await readFile(file, 'utf8')).split('\n').filter(Boolean).map(line => JSON.parse(line));
      note(`${label}: records`, rows.slice(fileRows).map(r => JSON.stringify(shape(r))).join('\n'));
      fileRows = rows.length;
    };
    // Watch a few seconds: the screen's last rows and the session record's status, whenever either changes.
    const watch = async (label, ms) => {
      let last = '';
      for (const end = Date.now() + ms; Date.now() < end; await delay(200)) {
        const frame = `[${await status()}]\n${tail(screen())}`;
        if (frame !== last) note(`${label}: frame +${ms - (end - Date.now())}ms`, frame);
        last = frame;
      }
    };
    const bang = async (cmd, ms = 2500) => { keys('-l', '!'); await delay(300); keys('-l', cmd); await delay(300); keys('Enter'); await watch(`!${cmd}`, ms); };
    const send = async (text, reply) => { keys('-l', text); await delay(400); keys('Enter'); if (reply) { await until(s => s.includes(reply)); await delay(600); await idle(); } };
    await idle();
    await newRecords('startup');
    if (option('--only') === 'running') {
      // Records while a command runs; Ctrl+C on one; the model's answer after the output, held.
      keys('-l', '!'); await delay(300); keys('-l', 'sleep 4; echo ccm:bx1'); await delay(300); keys('Enter');
      await watch('running (records at +1.5s)', 1500); await newRecords('mid-run');
      await until(s => /❯\s*$/m.test(s) && !/Running…/.test(s), 10_000); await watch('output, model answer held', 2500);
      await newRecords('output, answer held'); note('styled, answer held', tail(styled(), 16));
      api.release('bx1'); await idle(); await newRecords('answer released');
      keys('-l', '!'); await delay(300); keys('-l', 'sleep 30; echo never'); await delay(300); keys('Enter'); await watch('sleep 30', 1500);
      keys('C-c'); await watch('Ctrl+C on running', 2500); await newRecords('after Ctrl+C on running');
      keys('C-u'); await delay(300); keys('Escape'); await delay(300); await idle();
      const file = await transcript(sandbox.env.CLAUDE_CONFIG_DIR);
      if (file) await copyFile(file, path.join(output, `${version}-running.jsonl`));
      continue;
    }
    if (option('--only') === 'keys') {
      // The box in shell mode: how it looks, and which keys leave shell mode (Lectern clears a box with Ctrl+C).
      const box = label => note(label, tail(screen(), 6));
      keys('-l', '!'); await delay(300); box('empty shell box');
      keys('BSpace'); await delay(400); box('after Backspace on the empty shell box');
      keys('-l', '!'); await delay(300); keys('-l', 'echo x'); await delay(300); keys('C-c'); await delay(400); box('after Ctrl+C on a shell draft');
      keys('Escape'); await delay(400); box('then Escape');
      keys('-l', '!'); await delay(300); keys('-l', 'echo y'); await delay(300); keys('C-u'); await delay(400); box('after Ctrl+U on a shell draft');
      keys('BSpace'); await delay(400); box('then Backspace');
      keys('-l', '!'); await delay(300); keys('-l', 'echo z'); await delay(300); keys('Escape'); await delay(400); box('after Escape on a shell draft');
      keys('C-c'); await delay(300); keys('C-c'); await delay(300); keys('BSpace'); await delay(400); box('cleared');
      keys('-l', '!'); await delay(300); keys('-l', 'sleep 30'); keys('C-j'); keys('-l', 'echo two'); await delay(300); keys('Enter'); await delay(1500);
      keys('Escape'); await delay(800); note('styled box after Esc on a two-line command', tail(styled(), 7));
      keys('C-c'); await delay(400); box('after Ctrl+C'); keys('BSpace'); await delay(400); box('then Backspace');
      sandbox.tmux('set-buffer', '!echo again'); sandbox.tmux('paste-buffer', '-p', '-t', pane); await delay(500); box('pasted into the box'); keys('C-c'); await delay(300);
      continue;
    }
    log(`${version}: running`);
    await bang('sleep 3; echo slow-done', 5000); await idle(); await newRecords('running then done');
    note('styled after slow-done', tail(styled(), 10));
    await bang("printf '\\033[31mred\\033[0m plain\\n'; echo to-stderr >&2; exit 3"); await idle(); await newRecords('ansi, stderr, exit 3');
    note('styled after ansi', tail(styled(), 10));
    await bang('true', 1500); await idle(); await newRecords('no output');
    await bang('seq 1 3000', 3000); await idle(); await newRecords('long output');
    await bang('sleep 30; echo never', 1500); keys('Escape'); await watch('after Esc on sleep 30', 2500); await newRecords('after Esc');
    if (!/^❯\s*$/m.test(screen())) { keys('C-c'); await watch('after Ctrl+C on sleep 30', 2500); await newRecords('after Ctrl+C'); }
    await idle();
    await bang('sleep 30; echo never2', 1500); keys('C-c'); await watch('Ctrl+C first on sleep 30', 2500); await newRecords('after Ctrl+C first');
    await idle();
    log(`${version}: during a reply`);
    await send('Gated prompt ccm:bg1'); await until(s => /esc to interrupt/i.test(s));
    keys('-l', '!'); await delay(300); keys('-l', 'echo during-reply'); await delay(300); keys('Enter'); await watch('! during a reply', 2500);
    await newRecords('bang during reply (before release)');
    api.release('bg1'); await until(s => s.includes('Gated reply.')); await delay(800); await idle(); await watch('after release', 2000);
    await newRecords('bang during reply (after release)');
    log(`${version}: in a row`);
    await bang('echo one', 1200); await bang('echo two', 1200); await bang('echo three', 1200); await idle(); await newRecords('three in a row');
    await bang('echo context-line', 1500); await idle();
    await send('Prompt after bang ccm:af1', 'Reply after bang.'); await newRecords('bang then prompt');
    note('model saw (af1)', JSON.stringify(seen.af1, null, 1));
    await bang('echo a1', 1200); await bang('echo a2', 1200); await idle();
    await send('Prompt after two bangs ccm:af2', 'Reply after two.'); await newRecords('two bangs then prompt');
    note('model saw (af2)', JSON.stringify(seen.af2, null, 1));
    log(`${version}: two lines, pasted`);
    keys('-l', '!'); await delay(300); keys('-l', 'echo line1'); keys('C-j'); keys('-l', 'echo line2'); await delay(400);
    note('two-line box', tail(screen(), 8)); keys('Enter'); await watch('two-line', 2000); await idle(); await newRecords('two-line');
    sandbox.tmux('set-buffer', '!echo pasted-whole'); sandbox.tmux('paste-buffer', '-p', '-t', pane); await delay(500);
    note('pasted box', tail(screen(), 6)); keys('Enter'); await watch('pasted whole', 2000); await idle(); await newRecords('pasted whole');
    sandbox.tmux('set-buffer', '!  echo spaced'); sandbox.tmux('paste-buffer', '-p', '-t', pane); await delay(500);
    keys('Enter'); await watch('pasted spaced', 1500); await idle(); await newRecords('pasted with spaces');
    keys('-l', '!'); await delay(300); keys('-l', 'cd /tmp && pwd'); await delay(300); keys('Enter'); await watch('cd', 1500); await idle(); await newRecords('cd');
    keys('-l', '/rewind'); await delay(600); keys('Enter'); await until(s => /\(current\)/.test(s), 8000);
    note('native rewind list', screen()); keys('Escape'); await delay(500); keys('Escape'); await delay(500);
    const file = await transcript(sandbox.env.CLAUDE_CONFIG_DIR);
    if (file) await copyFile(file, path.join(output, `${version}.jsonl`));
  } finally {
    await writeFile(path.join(output, `${version}.txt`), lines.join('\n').replaceAll(sandbox.root, '/tmp/ccm-sandbox'));
    await sandbox.close(); await api.close();
  }
  log(`${version}: → ${output}`);
}
