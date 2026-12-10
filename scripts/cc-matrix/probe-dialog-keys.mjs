// node scripts/cc-matrix/probe-dialog-keys.mjs [--versions a,b] [--output dir] [--gap ms]
// Samples Claude Code's permission and question dialogs key by key, in the matrix sandbox (fresh config,
// loopback fake API, private tmux, permissions.defaultMode "default"): a Write's and a Bash command's
// dialog as first drawn (with styles), after each Down (keys `--gap` ms apart) and after Esc, and an
// AskUserQuestion dialog the same way. Written for 2.1.340, whose dialogs Lectern stopped reading. Then the
// panels slash commands open, after those turns: bare /goal, /effort, "Switch model?" (/model sonnet in a cached
// conversation), and /rewind's list and its confirmation (2.1.341 writes the keys' names in lower case).
// Writes probe.json per version.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureVersion } from './install.mjs';
import { resolveVersions } from './versions.mjs';
import { startFakeApi } from './fake-api.mjs';
import { createSandbox } from './sandbox.mjs';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const output = path.resolve(option('--output') ?? path.join('test-results', 'cc-dialog-probe'));
const gap = Number(option('--gap') ?? 600);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const { versions } = await resolveVersions({ list: option('--versions') });
const settings = JSON.stringify({ promptSuggestionEnabled: false, permissions: { defaultMode: 'default' } });
const composerReady = screen => /^❯\s*$/m.test(screen) && /^\s*─{20,}/m.test(screen);
const dialog = screen => /Do you want to|esc to cancel|to navigate/i.test(screen);
const tidy = text => text.split('\n').map(row => row.trimEnd()).join('\n').replace(/\n+$/, '');

async function settle(sandbox, pane, ms = 2500) {
  let last = '', stable = 0;
  for (const end = Date.now() + ms; Date.now() < end && stable < 3;) {
    await delay(150);
    const screen = tidy(sandbox.capture(pane));
    stable = screen === last ? stable + 1 : 0;
    last = screen;
  }
  return { plain: last, styled: tidy(sandbox.tmux('capture-pane', '-p', '-e', '-t', pane)) };
}
async function waitFor(sandbox, pane, test, ms = 20_000) {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const screen = tidy(sandbox.capture(pane));
    if (test(screen)) return screen;
    await delay(250);
  }
  return undefined;
}
function launch(sandbox, cwd) {
  const quote = arg => `'${arg.replaceAll("'", "'\\''")}'`;
  const command = 'exec ' + [path.join(sandbox.home, '.local', 'bin', 'claude'), '--settings', settings].map(quote).join(' ');
  const name = `lectern-dialogs-${Date.now() % 100000}`;
  sandbox.tmux('new-session', '-d', '-s', name, '-x', '120', '-y', '40', '-c', cwd, ...Object.entries(sandbox.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), command);
  return sandbox.tmux('list-panes', '-t', name, '-F', '#{pane_id}').trim();
}
const send = async (sandbox, pane, text) => { sandbox.tmux('send-keys', '-t', pane, '-l', text); await delay(400); sandbox.tmux('send-keys', '-t', pane, 'Enter'); };

for (const version of versions) {
  const dir = path.join(output, version);
  await mkdir(dir, { recursive: true });
  const binary = await ensureVersion(version, { log: line => console.log(line) });
  const api = await startFakeApi({ logFile: path.join(dir, 'fake-api.jsonl') });
  const sandbox = await createSandbox({ version, binary, api });
  const cwd = path.join(sandbox.work, 'dialog-project');
  const result = { version, gap, cases: {} };
  const ask = (questions) => ({ type: 'tool_use', name: 'AskUserQuestion', input: { questions } });
  const drink = { question: 'Which drink should we serve?', header: 'Drink', multiSelect: false,
    options: [{ label: 'Tea', description: 'A warm infusion.' }, { label: 'Juice', description: 'A cold drink.' }] };
  const only = (option('--cases') ?? '').split(',').filter(Boolean);
  const allCases = [
    { id: 'write', block: { type: 'tool_use', name: 'Write', input: { file_path: path.join(cwd, 'denied.md'), content: '# Denied\n' } }, downs: 2 },
    { id: 'bash', block: { type: 'tool_use', name: 'Bash', input: { command: 'echo probe > probe.txt', description: 'Write a probe file' } }, downs: 2 },
    { id: 'question', block: ask([drink]), downs: 2 },
    // Typing into the free-text row, then Enter.
    { id: 'question-type', block: ask([drink]), keys: ['Down', 'Down', { text: 'Lemonade please' }, 'Enter'] },
    { id: 'question-multi', block: ask([{ question: 'Which toppings?', header: 'Toppings', multiSelect: true,
      options: [{ label: 'Cheese', description: 'Melted.' }, { label: 'Olives', description: 'Black.' }, { label: 'Basil', description: 'Fresh.' }] }]),
      keys: ['Space', 'Down', 'Space', 'Down', 'Down', 'Down', 'Down', 'Enter'] },
    { id: 'question-two', block: ask([drink, { question: 'Which size?', header: 'Size', multiSelect: false,
      options: [{ label: 'Small', description: 'A cup.' }, { label: 'Large', description: 'A mug.' }] }]),
      keys: ['Enter', 'Down', 'Enter', 'Enter'] },
    { id: 'question-two-multi', block: ask([drink, { question: 'Which snacks should we pack?', header: 'Snacks', multiSelect: true,
      options: [{ label: 'Fruit', description: 'Fresh fruit.' }, { label: 'Bread', description: 'Fresh bread.' }] }]),
      keys: ['Enter', 'Space', 'Down', 'Space', 'Down', 'Down', 'Enter', 'Enter'] },
    { id: 'question-preview', block: ask([{ question: 'Which layout?', header: 'Layout', multiSelect: false,
      options: [{ label: 'Grid', description: 'Cards.', preview: '+--+--+\n|a |b |\n+--+--+' }, { label: 'List', description: 'Rows.', preview: 'a\nb\nc' }] }]),
      keys: ['Down', 'Enter'] },
    { id: 'question-long', block: ask([{ question: 'We have two options for the deployment script, and each has trade-offs that matter for the team. The first keeps the old flags; the second is simpler but breaks scripts.\n\nWhich one should we use?', header: 'Script', multiSelect: false,
      options: [{ label: 'Keep flags', description: 'Compatible.' }, { label: 'Simplify', description: 'Breaks old scripts that call it with the long flag names.' }] }]),
      keys: ['Enter'] },
    { id: 'goal', command: '/goal', ready: /No goal set|Goal active/, keys: ['Escape'] },
    { id: 'effort', command: '/effort', ready: /^\s*Effort\s*$/m, keys: ['Escape'] },
    { id: 'model', command: '/model sonnet', ready: /Switch model\?/, keys: ['Escape'] },
    { id: 'rewind', command: '/rewind', ready: /Restore the (?:code and\/or )?conversation/, keys: ['Up', 'Enter', 'Escape', 'Escape'] },
  ];
  const cases = only.length ? allCases.filter(item => only.includes(item.id)) : allCases;
  try {
    await mkdir(cwd, { recursive: true });
    const configFile = path.join(sandbox.config, '.claude.json');
    const config = JSON.parse(await readFile(configFile, 'utf8'));
    config.projects[cwd] = { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true };
    await writeFile(configFile, JSON.stringify(config, null, 2));
    const pane = launch(sandbox, cwd);
    await waitFor(sandbox, pane, composerReady);
    for (const item of cases) {
      console.log(`${version} · ${item.id}`);
      if (item.block) api.script(item.id, ({ step }) => step === 0 ? { blocks: [item.block] } : { text: `Done ${item.id} (ccm-${item.id}-done).` });
      await send(sandbox, pane, item.command ?? `Probe ${item.id} ccm:${item.id}`);
      const record = { frames: [] };
      if (!await waitFor(sandbox, pane, screen => item.ready ? item.ready.test(screen) : dialog(screen))) { record.missing = tidy(sandbox.capture(pane)); result.cases[item.id] = record; continue; }
      record.frames.push({ after: 'shown', ...await settle(sandbox, pane) });
      const keys = item.keys ?? [...Array.from({ length: item.downs }, () => 'Down'), 'Escape'];
      for (const [i, key] of keys.entries()) {
        if (typeof key === 'string') sandbox.tmux('send-keys', '-t', pane, key); else sandbox.tmux('send-keys', '-t', pane, '-l', key.text);
        await delay(gap);
        record.frames.push({ after: `${i + 1}: ${typeof key === 'string' ? key : JSON.stringify(key.text)}`, ...await settle(sandbox, pane, key === 'Escape' || key === 'Enter' ? 4000 : 2500) });
      }
      // Whatever is still open goes away before the next case.
      if (!composerReady(tidy(sandbox.capture(pane)))) { sandbox.tmux('send-keys', '-t', pane, 'Escape'); await delay(1500); }
      result.cases[item.id] = record;
      await waitFor(sandbox, pane, composerReady, 10_000);
      await delay(800);
    }
  } finally {
    await writeFile(path.join(dir, 'probe.json'), JSON.stringify(result, null, 2));
    result.leftovers = await sandbox.close();
    await api.close();
  }
  console.log(`${version}: ${path.join(dir, 'probe.json')}`);
}
