// node scripts/cc-matrix/probe-btw-files.mjs [--versions a,b]
// Whether Claude Code keeps a /btw side question anywhere on disk: asks one whose question and answer
// carry a random marker, closes the panel, then lists every file under the sandbox (home, config,
// working folder) and the CLI's temporary folder for this sandbox that holds the marker, while
// Claude Code runs and again after it exits. Only file names are printed, never contents.
import crypto from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ensureVersion } from './install.mjs';
import { resolveVersions } from './versions.mjs';
import { startFakeApi } from './fake-api.mjs';
import { createSandbox } from './sandbox.mjs';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const { versions } = await resolveVersions({ list: option('--versions') });
const settings = JSON.stringify({ promptSuggestionEnabled: false, permissions: { defaultMode: 'auto' } });

/** Files under `root` (no links followed) whose bytes contain `needle`. */
async function holding(root, needle) {
  const found = [];
  const walk = async dir => {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && (await stat(full)).size < 64 * 1024 * 1024 && (await readFile(full)).includes(needle)) found.push(full);
    }
  };
  await walk(root);
  return found;
}

for (const version of versions) {
  const binary = await ensureVersion(version, { log: line => console.log(line) });
  const api = await startFakeApi({});
  const question = `QBTW${crypto.randomBytes(6).toString('hex')}`, answer = `ABTW${crypto.randomBytes(6).toString('hex')}`;
  api.script('btwfiles', () => ({ text: `The side answer ${answer}.` }));
  const sandbox = await createSandbox({ version, binary, api, label: `${version}-btwfiles` });
  try {
    const quote = arg => `'${arg.replaceAll("'", "'\\''")}'`;
    const command = 'exec ' + [path.join(sandbox.home, '.local', 'bin', 'claude'), '--settings', settings, '--session-id', crypto.randomUUID()].map(quote).join(' ');
    sandbox.tmux('new-session', '-d', '-s', 'lectern-btwfiles', '-x', '120', '-y', '40', '-c', sandbox.work, ...Object.entries(sandbox.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), command);
    const pane = sandbox.tmux('list-panes', '-t', 'lectern-btwfiles', '-F', '#{pane_id}').trim();
    const keys = (...k) => sandbox.tmux('send-keys', '-t', pane, ...k);
    const until = async (test, ms = 20_000) => { for (const end = Date.now() + ms; Date.now() < end && !test(sandbox.capture(pane));) await delay(100); };
    await until(screen => /^❯\s*$/m.test(screen));
    keys('-l', 'Hello there ccm:hello'); await delay(300); keys('Enter');
    await until(screen => /OK\./.test(screen)); await delay(800);
    keys('-l', `/btw ${question} ccm:btwfiles`); await delay(400); keys('Enter');
    await until(screen => screen.includes(answer));
    const shown = sandbox.capture(pane).includes(answer);
    keys('Escape'); await delay(2000);
    // The CLI's temporary folder for this sandbox's project (task outputs and the like).
    const temp = path.join(os.tmpdir(), `claude-${process.getuid?.() ?? 0}`);
    const tempDirs = (await readdir(temp).catch(() => [])).filter(name => name.includes(path.basename(sandbox.root).replace(/[^A-Za-z0-9]/g, '-'))).map(name => path.join(temp, name));
    const scan = async () => {
      const files = [];
      for (const root of [sandbox.root, ...tempDirs]) for (const needle of [question, answer]) files.push(...(await holding(root, needle)).map(file => `${needle === question ? 'question' : 'answer'}: ${file.replace(sandbox.root, '<sandbox>')}`));
      return [...new Set(files)];
    };
    const running = await scan();
    keys('C-c'); await delay(300); keys('C-c'); await delay(2500);
    const exited = await scan();
    console.log(JSON.stringify({ version, answerShown: shown, tempDirs: tempDirs.length, whileRunning: running, afterExit: exited }));
  } finally {
    await sandbox.close(); await api.close();
  }
}
