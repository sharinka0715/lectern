// node scripts/cc-matrix/probe-transcript-records.mjs [--versions a,b] [--output dir] [--turns 30]
// Samples what Claude Code writes to a session's transcript, in the matrix sandbox (loopback fake API, private
// tmux, Lectern's launch settings, auto mode checked locally as in the matrix's folders: CLAUDE_CODE_AUTO_MODE_SERVER=0
// in the user's settings). A fresh configuration: the first tool call that needs the check gets auto mode's notice
// (2.1.340+ write it once per configuration, a system/informational record that is a child of that call); Esc while
// the call runs writes its result and the interruption beside that notice. Then a plain reply, a tool call that
// runs, and --turns short prompts, so the request records of 2.1.341 (api-request, api-request-blob, …, no uuid)
// pile up as in a long conversation. Writes <output>/<version>/session.jsonl (the sandbox path replaced by
// /tmp/ccm-sandbox), screens.txt and records.json: how many lines the transcript had while the stopped turn waited for
// the next prompt (stoppedLines), and per record type how many, their sizes, whether they have a uuid, parentUuid,
// sessionId, cwd or timestamp, and their keys.
import crypto from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureVersion } from './install.mjs';
import { resolveVersions } from './versions.mjs';
import { startFakeApi } from './fake-api.mjs';
import { createSandbox } from './sandbox.mjs';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const output = path.resolve(option('--output') ?? path.join('test-results', 'cc-transcript-records'));
const turns = Number(option('--turns') ?? 30);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const { versions } = await resolveVersions({ list: option('--versions') });
// Lectern's per-process settings (src/backend/launch-settings.ts), statusLine aside.
const settings = JSON.stringify({ promptSuggestionEnabled: false, enableWorkflows: true, permissions: { defaultMode: 'auto' } });

for (const version of versions) {
  const dir = path.join(output, version);
  await mkdir(dir, { recursive: true });
  const binary = await ensureVersion(version, { log: line => console.log(line) });
  const api = await startFakeApi({});
  api.script('rec-tool', ({ step }) => step === 0 ? { blocks: [{ type: 'tool_use', name: 'Bash', input: { command: 'node -e "setTimeout(() => {}, 40000)"', description: 'Wait a while' } }] }
    : { text: 'Never reached (ccm-rec-tool-done).' });
  api.script('rec-text', () => ({ text: 'A plain reply (ccm-rec-text-done).' }));
  api.script('rec-run', ({ step }) => step === 0 ? { blocks: [{ type: 'tool_use', name: 'Bash', input: { command: 'echo ccm-rec-ran', description: 'Say it ran' } }] }
    : { text: 'It ran (ccm-rec-run-done).' });
  api.script('rec-many', () => ({ text: 'Short answer (ccm-rec-many-done).' }));
  const sandbox = await createSandbox({ version, binary, api, label: `${version}-records` });
  const clean = text => text.replaceAll(sandbox.root, '/tmp/ccm-sandbox');
  const screens = [];
  try {
    await writeFile(path.join(sandbox.config, 'settings.json'), JSON.stringify({ autoUpdates: false, env: { CLAUDE_CODE_AUTO_MODE_SERVER: '0' } }));
    const sessionId = crypto.randomUUID();
    const quote = arg => `'${arg.replaceAll("'", "'\\''")}'`;
    const command = 'exec ' + [path.join(sandbox.home, '.local', 'bin', 'claude'), '--settings', settings, '--session-id', sessionId].map(quote).join(' ');
    sandbox.tmux('new-session', '-d', '-s', 'lectern-records', '-x', '120', '-y', '40', '-c', sandbox.work, ...Object.entries(sandbox.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), command);
    const pane = sandbox.tmux('list-panes', '-t', 'lectern-records', '-F', '#{pane_id}').trim();
    const keys = (...k) => sandbox.tmux('send-keys', '-t', pane, ...k);
    const shot = label => screens.push(`===== ${label}\n${sandbox.capture(pane).trimEnd()}`);
    const until = async (test, ms, label) => {
      for (const end = Date.now() + ms; Date.now() < end; await delay(150)) if (test(sandbox.capture(pane))) return true;
      shot(`timeout: ${label}`);
      return false;
    };
    const idle = screen => /^❯\s*$/m.test(screen) && !/esc to interrupt/i.test(screen.split('\n').slice(-8).join('\n'));
    const send = async text => { keys('-l', text); await delay(300); keys('Enter'); };
    await until(idle, 30_000, 'input box');
    await send('Tool stop ccm:rec-tool');
    await until(screen => /setTimeout/.test(screen) && /esc to interrupt/i.test(screen), 30_000, 'the tool runs');
    await delay(2500);
    shot('tool running');
    keys('Escape');
    await delay(1500);
    await until(idle, 20_000, 'stopped');
    shot('stopped');
    // What the transcript holds while Claude Code waits for the next prompt.
    await delay(3000);
    const jsonl = async () => { const file = (await sandbox.projectFiles()).find(name => name.endsWith(`${sessionId}.jsonl`)); return file ? readFile(file, 'utf8') : ''; };
    const stoppedLines = (await jsonl()).split('\n').filter(Boolean).length;
    await send('Plain reply ccm:rec-text');
    await until(screen => /ccm-rec-text-done/.test(screen) && idle(screen), 30_000, 'plain reply');
    await send('Run a tool ccm:rec-run');
    await until(screen => /ccm-rec-run-done/.test(screen) && idle(screen), 30_000, 'tool reply');
    shot('tool ran');
    for (let i = 0; i < turns; i++) {
      await send(`Prompt ${i + 1} ccm:rec-many`);
      await until(screen => (screen.match(/ccm-rec-many-done/g) ?? []).length >= 1 && idle(screen), 30_000, `prompt ${i + 1}`);
      await delay(300);
    }
    shot('done');
    await delay(1500);
    const file = (await sandbox.projectFiles()).find(name => name.endsWith(`${sessionId}.jsonl`));
    const text = file ? await readFile(file, 'utf8') : '';
    await writeFile(path.join(dir, 'session.jsonl'), clean(text));
    const types = {};
    for (const line of text.split('\n').filter(Boolean)) {
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      const type = [record.type, record.subtype].filter(Boolean).join('/');
      const entry = types[type] ??= { count: 0, bytes: 0, maxBytes: 0, uuid: 0, parentUuid: 0, sessionId: 0, cwd: 0, timestamp: 0, keys: [] };
      entry.count++;
      entry.bytes += Buffer.byteLength(line);
      entry.maxBytes = Math.max(entry.maxBytes, Buffer.byteLength(line));
      for (const key of ['uuid', 'parentUuid', 'sessionId', 'cwd', 'timestamp']) if (typeof record[key] === 'string') entry[key]++;
      entry.keys = [...new Set([...entry.keys, ...Object.keys(record)])];
    }
    await writeFile(path.join(dir, 'records.json'), JSON.stringify({ version, bytes: Buffer.byteLength(text), stoppedLines, types }, null, 2));
    console.log(`${version}: ${JSON.stringify(Object.fromEntries(Object.entries(types).map(([type, entry]) => [type, [entry.count, entry.maxBytes]])))}`);
  } catch (error) { screens.push(`error ${error?.stack ?? error}`); }
  finally {
    await writeFile(path.join(dir, 'screens.txt'), clean(screens.join('\n')));
    const leftovers = await sandbox.close();
    if (leftovers.length) console.log(`leftovers ${JSON.stringify(leftovers)}`);
    await api.close();
  }
}
