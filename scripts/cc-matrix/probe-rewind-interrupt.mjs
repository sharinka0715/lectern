// node scripts/cc-matrix/probe-rewind-interrupt.mjs [--versions a,b] [--output dir]
// Claude Code's /rewind list around interrupted turns: Esc while a tool runs, while text streams, before
// any output, and with a prompt queued behind a running tool. After each interruption (and at the end)
// the native list and the transcript as it is then are saved: <output>/<version>-<label>.{txt,jsonl}.
import crypto from 'node:crypto';
import { copyFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureVersion } from './install.mjs';
import { resolveVersions } from './versions.mjs';
import { startFakeApi } from './fake-api.mjs';
import { createSandbox } from './sandbox.mjs';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const output = path.resolve(option('--output') ?? path.join('test-results', 'cc-rewind-interrupt'));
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
  for (const n of [1, 3, 5, 7, 10]) api.script(`ri${n}`, () => ({ text: `Reply ${n}.` }));
  const slowTool = ({ step }) => step === 0 ? { blocks: [{ type: 'tool_use', name: 'Bash', input: { command: 'sleep 8', description: 'Wait' } }] } : { text: 'Tool finished.' };
  api.script('ri2', slowTool); api.script('ri8', slowTool);
  api.script('ri4', () => ({ text: Array.from({ length: 200 }, (_, i) => `word${i}`).join(' '), delayMs: 120, chunk: 6 }));
  api.script('ri6', () => ({ text: 'Never shown.', gate: 'ri6' }));
  api.script('ri9', () => ({ text: 'Reply 9.' }));
  const sandbox = await createSandbox({ version, binary, api, label: `${version}-rewind-int` });
  const lines = [];
  const note = (label, value) => lines.push(`>>>>> ${label}\n${typeof value === 'string' ? value : JSON.stringify(value, null, 1)}`);
  try {
    const quote = arg => `'${arg.replaceAll("'", "'\\''")}'`;
    const command = 'exec ' + [path.join(sandbox.home, '.local', 'bin', 'claude'), '--settings', settings, '--session-id', crypto.randomUUID()].map(quote).join(' ');
    sandbox.tmux('new-session', '-d', '-s', 'lectern-ri', '-x', '120', '-y', '60', '-c', sandbox.work, ...Object.entries(sandbox.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), command);
    const pane = sandbox.tmux('list-panes', '-t', 'lectern-ri', '-F', '#{pane_id}').trim();
    const keys = (...k) => sandbox.tmux('send-keys', '-t', pane, ...k);
    const screen = () => sandbox.capture(pane);
    const until = async (test, ms = 30_000) => { for (const end = Date.now() + ms; Date.now() < end; await delay(150)) if (test(screen())) return true; note('timeout', screen()); return false; };
    const idle = () => until(s => /^❯\s*$/m.test(s) && !/esc to interrupt/.test(s));
    const send = async (text, reply) => { keys('-l', text); await delay(400); keys('Enter'); if (reply) { await until(s => s.includes(reply)); await delay(600); await idle(); } };
    const box = () => screen().split('\n').filter(l => /^❯/.test(l)).at(-1) ?? '';
    const clearBox = async () => { for (let i = 0; i < 6 && !/^❯\s*$/.test(box()); i++) { keys('C-u'); await delay(250); } };
    const snapshot = async label => {
      await clearBox(); await idle();
      keys('-l', '/rewind'); await delay(600); keys('Enter'); await until(s => /\(current\)/.test(s));
      await writeFile(path.join(output, `${version}-${label}.txt`), screen().replaceAll(sandbox.root, '/tmp/ccm-sandbox'));
      const file = await transcript(sandbox.env.CLAUDE_CONFIG_DIR);
      if (file) await copyFile(file, path.join(output, `${version}-${label}.jsonl`));
      keys('Escape'); await delay(500); keys('Escape'); await delay(500); await clearBox(); await idle();
    };
    await idle();
    await send('Start ccm:ri1', 'Reply 1.');
    await send('Tool then stop ccm:ri2'); await until(s => /sleep 8/.test(s) && /esc to interrupt/.test(s)); await delay(800);
    keys('Escape'); await delay(1500); note('after tool stop', screen().split('\n').slice(-12).join('\n')); await snapshot('tool-stop');
    await send('After tool stop ccm:ri3', 'Reply 3.');
    await send('Stream then stop ccm:ri4'); await until(s => /word2\d/.test(s)); keys('Escape'); await delay(1500);
    note('after stream stop', screen().split('\n').slice(-12).join('\n')); await snapshot('stream-stop');
    await send('After stream stop ccm:ri5', 'Reply 5.');
    await send('Stop before output ccm:ri6'); await until(s => /esc to interrupt/.test(s)); await delay(600); keys('Escape'); await delay(1500);
    note('after early stop', screen().split('\n').slice(-12).join('\n')); await snapshot('early-stop'); api.release('ri6');
    await send('After early stop ccm:ri7', 'Reply 7.');
    await send('Tool with queue ccm:ri8'); await until(s => /sleep 8/.test(s) && /esc to interrupt/.test(s));
    await send('Queued then stopped ccm:ri9'); await delay(800); keys('Escape'); await delay(2000);
    note('after queued stop', screen().split('\n').slice(-14).join('\n')); await snapshot('queued-stop');
    await send('Last ccm:ri10', 'Reply 10.');
    await snapshot('final');
  } finally {
    await writeFile(path.join(output, `${version}.txt`), lines.join('\n').replaceAll(sandbox.root, '/tmp/ccm-sandbox'));
    await sandbox.close(); await api.close();
  }
  console.log(`${version}: → ${output}`);
}
