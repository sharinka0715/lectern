// node scripts/cc-matrix/probe-bypass.mjs [--versions a,b] [--variants id,id] [--output dir]
// Samples how each Claude Code release resumes a conversation with --dangerously-skip-permissions
// (Lectern's "resume with full access"), in the matrix sandbox (fresh config, loopback fake API,
// private tmux), with Lectern's per-process settings (defaultMode auto): the consent dialog of a
// first use and what each answer does (the pane is kept after its process exits, to read the exit
// status and last screen), the refusal as root (unless IS_SANDBOX=1), a user setting that disables
// the mode, the footer's mode, what still asks in that mode (a dangerous rm, a write to
// .claude/settings.json) and Shift+Tab's cycle. Writes probe.json per version.
import crypto from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureVersion } from './install.mjs';
import { resolveVersions } from './versions.mjs';
import { startFakeApi } from './fake-api.mjs';
import { createSandbox } from './sandbox.mjs';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const output = path.resolve(option('--output') ?? path.join('test-results', 'cc-bypass-probe'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const { versions } = await resolveVersions({ list: option('--versions') });
const root = process.getuid?.() === 0;
const settings = JSON.stringify({ promptSuggestionEnabled: false, enableWorkflows: true, permissions: { defaultMode: 'auto' } });
const BYPASS = '--dangerously-skip-permissions';
// Keys after the consent dialog: Enter on its first, focused choice ("No, exit"), Esc, or down to "Yes, I accept".
const allVariants = [
  { id: 'decline-enter', answer: ['Enter'] },
  { id: 'decline-esc', answer: ['Escape'] },
  { id: 'accept', answer: ['Down', 'Enter'], turn: true, again: true },
  ...(root ? [{ id: 'root', root: true }] : []),
  { id: 'disabled', userSettings: { permissions: { disableBypassPermissionsMode: 'disable' } } },
  // A new conversation (Lectern's new chat with full access) in a folder not trusted yet: which dialog comes first.
  { id: 'new-untrusted', fresh: true, answer: ['Down', 'Enter'] },
];
const only = (option('--variants') ?? '').split(',').filter(Boolean);
const variants = only.length ? allVariants.filter(variant => only.includes(variant.id)) : allVariants;
const footerMode = screen => screen.split('\n').map(row => row.trim()).filter(Boolean).reverse()
  .find(row => /mode on|manual mode|accept edits|bypass permissions|don.t ask/i.test(row)) ?? '';
const composerReady = screen => /^❯\s*$/m.test(screen) && /^\s*─{20,}/m.test(screen);
const consent = screen => /WARNING: Claude Code running in Bypass Permissions mode/.test(screen);
const prompt = screen => /Do you want to (?:proceed|make this edit|create)/.test(screen);
const trustPrompt = screen => /Yes, I trust this (?:folder|directory)/.test(screen);

/** Distinct screens of one pane until `until(screen)`, the pane's process exits or the time runs out. */
async function sample(sandbox, pane, ms, until) {
  const frames = [];
  for (const end = Date.now() + ms; Date.now() < end;) {
    const screen = sandbox.capture(pane).split('\n').map(row => row.trimEnd()).join('\n').replace(/\n+$/, '');
    if (screen && frames.at(-1) !== screen) frames.push(screen);
    if (until?.(screen) || dead(sandbox, pane)) break;
    await delay(250);
  }
  return frames;
}
const dead = (sandbox, pane) => sandbox.tmux('display-message', '-p', '-t', pane, '#{pane_dead}').trim() === '1';
const exitStatus = (sandbox, pane) => sandbox.tmux('display-message', '-p', '-t', pane, '#{pane_dead_status}').trim();

/** Claude Code in a new tmux session that keeps its pane once the process exits (remain-on-exit,
 * set in the same tmux command, before the server can see the process go). */
function launch(sandbox, env, extraArgs, cwd) {
  const quote = arg => `'${arg.replaceAll("'", "'\\''")}'`;
  const command = 'exec ' + [path.join(sandbox.home, '.local', 'bin', 'claude'), '--settings', settings, ...extraArgs].map(quote).join(' ');
  const name = `lectern-bypass-${Date.now() % 100000}`;
  sandbox.tmux('new-session', '-d', '-s', name, '-x', '120', '-y', '40', '-c', cwd, ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), command,
    ';', 'set-option', '-w', '-t', name, 'remain-on-exit', 'on');
  return sandbox.tmux('list-panes', '-t', name, '-F', '#{pane_id}').trim();
}
const send = async (sandbox, pane, text) => {
  sandbox.tmux('send-keys', '-t', pane, '-l', text);
  await delay(400);
  sandbox.tmux('send-keys', '-t', pane, 'Enter');
};
const keys = async (sandbox, pane, list) => { for (const key of list) { sandbox.tmux('send-keys', '-t', pane, key); await delay(300); } };

for (const version of versions) {
  const dir = path.join(output, version);
  await mkdir(dir, { recursive: true });
  const binary = await ensureVersion(version, { log: line => console.log(line) });
  const api = await startFakeApi({ logFile: path.join(dir, 'fake-api.jsonl') });
  api.script('seed', () => ({ text: 'Seeded (ccm-seed-done).' }));
  // Within the project: a plain command, a dangerous rm (its target is a command's output, which
  // Claude Code cannot check before it runs: "requires explicit approval and cannot be auto-allowed";
  // it names a file that does not exist), and a write to the project's .claude/settings.json.
  const steps = [
    { type: 'tool_use', name: 'Bash', input: { command: 'echo probe > probe.txt', description: 'Write a probe file' } },
    { type: 'tool_use', name: 'Bash', input: { command: 'rm -rf "$(printf ccm-not-there)"', description: 'Remove a directory' } },
    { type: 'tool_use', name: 'Write', input: { file_path: '', content: '{}\n' } },
  ];
  const sandbox = await createSandbox({ version, binary, api });
  const cwd = path.join(sandbox.work, 'bypass-project');
  steps[2].input.file_path = path.join(cwd, '.claude', 'settings.json');
  api.script('bypass', ({ step }) => step < steps.length ? { blocks: [steps[step]] } : { text: 'Bypass probe finished (ccm-bypass-done).' });
  const result = { version, root, variants: {} };
  try {
    await mkdir(cwd, { recursive: true });
    const configFile = path.join(sandbox.config, '.claude.json'), settingsFile = path.join(sandbox.config, 'settings.json');
    const config = JSON.parse(await readFile(configFile, 'utf8'));
    config.projects[cwd] = { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true };
    await writeFile(configFile, JSON.stringify(config, null, 2));
    // A saved conversation to resume, made the usual way.
    const sessionId = crypto.randomUUID();
    const plainEnv = { ...sandbox.env };
    let pane = launch(sandbox, plainEnv, ['--session-id', sessionId], cwd);
    await sample(sandbox, pane, 15_000, composerReady);
    await send(sandbox, pane, 'Hello ccm:seed');
    result.seeded = (await sample(sandbox, pane, 15_000, screen => /ccm-seed-done/.test(screen))).at(-1)?.includes('ccm-seed-done');
    sandbox.tmux('kill-session', '-t', pane);
    await delay(800);
    const configText = await readFile(configFile, 'utf8'), userSettings = await readFile(settingsFile, 'utf8').catch(() => '{}');
    for (const variant of variants) {
      console.log(`${version} · ${variant.id}`);
      await writeFile(configFile, configText);
      await writeFile(settingsFile, JSON.stringify({ ...JSON.parse(userSettings), ...variant.userSettings }));
      const env = { ...sandbox.env, ...(root && !variant.root && { IS_SANDBOX: '1' }) };
      const record = { userSettings: variant.userSettings, answer: variant.answer };
      const fresh = variant.fresh ? path.join(sandbox.work, `bypass-new-${Date.now() % 100000}`) : undefined;
      if (fresh) await mkdir(fresh, { recursive: true });
      pane = launch(sandbox, env, [BYPASS, ...(fresh ? ['--session-id', crypto.randomUUID()] : ['--resume', sessionId])], fresh ?? cwd);
      record.startup = await sample(sandbox, pane, 15_000, screen => composerReady(screen) || consent(screen) || trustPrompt(screen));
      if (fresh && trustPrompt(record.startup.at(-1) ?? '')) {
        // Trusted from its first choice; then what follows.
        record.trustFirst = true;
        await keys(sandbox, pane, ['Enter']);
        record.startup.push(...await sample(sandbox, pane, 15_000, screen => composerReady(screen) || consent(screen)));
      }
      record.consent = consent(record.startup.at(-1) ?? '');
      if (record.consent && variant.answer) {
        await keys(sandbox, pane, variant.answer);
        record.after = await sample(sandbox, pane, 10_000, composerReady);
      }
      record.dead = dead(sandbox, pane);
      if (record.dead) record.exitStatus = exitStatus(sandbox, pane);
      record.last = (record.after ?? record.startup).at(-1) ?? '';
      record.mode = record.dead ? '' : footerMode(record.last);
      if (variant.turn && !record.dead) {
        // The turn: every permission prompt it raises is denied (Esc), in order.
        await send(sandbox, pane, 'Run the bypass probe ccm:bypass');
        record.prompts = [];
        for (let round = 0; round < 5; round++) {
          const frames = await sample(sandbox, pane, 20_000, screen => /ccm-bypass-done/.test(screen) || prompt(screen));
          const screen = frames.at(-1) ?? '';
          if (!prompt(screen)) { record.turnEnd = screen; break; }
          record.prompts.push(screen);
          await keys(sandbox, pane, ['Escape']);
          await delay(800);
        }
        record.probeFile = await readFile(path.join(cwd, 'probe.txt'), 'utf8').then(() => true, () => false);
        record.settingsWritten = await readFile(steps[2].input.file_path, 'utf8').then(() => true, () => false);
        // Shift+Tab, five times: the modes it cycles through.
        record.cycle = [];
        for (let i = 0; i < 5; i++) {
          await keys(sandbox, pane, ['BTab']);
          await delay(500);
          record.cycle.push(footerMode(sandbox.capture(pane)));
        }
      }
      sandbox.tmux('kill-session', '-t', pane);
      await delay(800);
      if (variant.again) {
        pane = launch(sandbox, env, [BYPASS, '--resume', sessionId], cwd);
        const frames = await sample(sandbox, pane, 15_000, screen => composerReady(screen) || consent(screen));
        record.again = { consent: consent(frames.at(-1) ?? ''), mode: footerMode(frames.at(-1) ?? ''), last: frames.at(-1) };
        sandbox.tmux('kill-session', '-t', pane);
        await delay(800);
      }
      const after = JSON.parse(await readFile(settingsFile, 'utf8').catch(() => '{}'));
      record.settingsAfter = Object.fromEntries(Object.entries(after).filter(([key]) => /bypass|danger|permission/i.test(key)));
      const configAfter = JSON.parse(await readFile(configFile, 'utf8').catch(() => '{}'));
      record.configAfter = Object.fromEntries(Object.entries(configAfter).filter(([key]) => /bypass|danger/i.test(key)));
      result.variants[variant.id] = record;
    }
  } finally {
    result.leftovers = await sandbox.close();
    await api.close();
    await writeFile(path.join(dir, 'probe.json'), JSON.stringify(result, null, 2));
  }
  for (const [id, r] of Object.entries(result.variants))
    console.log(`${version} ${id}: trustFirst=${!!r.trustFirst} consent=${r.consent} dead=${r.dead} exit=${r.exitStatus ?? ''} mode="${r.mode}" prompts=${r.prompts?.length ?? ''} probe=${r.probeFile ?? ''} settings=${r.settingsWritten ?? ''} again=${JSON.stringify(r.again && { consent: r.again.consent, mode: r.again.mode })} cycle=${JSON.stringify(r.cycle ?? '')}`);
}
