// node scripts/cc-matrix/probe-trust.mjs [--versions a,b] [--variants id,id] [--output dir]
// npx tsx scripts/cc-matrix/probe-trust.mjs --lectern …: answered by Lectern's NativeDirectoryTrust instead.
// Samples Claude Code's folder trust prompt in the matrix sandbox (fresh config, loopback fake API,
// private tmux): a plain folder, a git repository's root and a folder inside it, the home folder
// (plain, and as a repository's root), a repository with a linked worktree, project settings that
// pre-approve permissions or run commands, and narrow or short windows. `flags` variants also seed
// feature flags named near the trust prompt's text (tengu_velvet_gadget, tengu_quiet_zebra) three ways:
// cached GrowthBook values in the config, CLAUDE_INTERNAL_FC_OVERRIDES, and network access for flags
// (refused by the fake API's proxy). Each variant starts from the same config; after the prompt "Yes"
// is chosen and the config entries Claude Code then wrote are kept (`configChanges`). Writes JSON per
// version; samples are in tests/fixtures/trust-<version>/.
// 2.1.345 and 2.1.347 (2026-12-15): the flags changed no screen. A linked or bare-repository worktree
// shows the repository block for its main repository; the program's worktree texts ("This folder says
// it's in a worktree of:", "Trust every worktree of:", "Yes, trust every listed worktree") and "To trust
// this folder, first make the window taller" never showed: under about ten rows there is no Yes at all.
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureVersion } from './install.mjs';
import { resolveVersions } from './versions.mjs';
import { startFakeApi } from './fake-api.mjs';
import { createSandbox } from './sandbox.mjs';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const output = path.resolve(option('--output') ?? path.join('test-results', 'cc-trust-probe'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const { versions } = await resolveVersions({ list: option('--versions') });
const FLAGS = { tengu_velvet_gadget: true, tengu_quiet_zebra: true };
const author = { GIT_AUTHOR_NAME: 'ccm', GIT_AUTHOR_EMAIL: 'ccm@example.invalid', GIT_COMMITTER_NAME: 'ccm', GIT_COMMITTER_EMAIL: 'ccm@example.invalid', GIT_CONFIG_NOSYSTEM: '1' };
const git = (sandbox, cwd, ...gitArgs) => execFileSync('git', gitArgs, { cwd, env: { ...sandbox.env, ...author }, stdio: 'pipe' }).toString();

async function folder(dir, files = {}) {
  await mkdir(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  }
  return dir;
}
async function repo(sandbox, dir, files = {}) {
  await folder(dir, { 'README.md': 'probe\n', ...files });
  git(sandbox, dir, '-c', 'init.defaultBranch=main', 'init', '-q');
  git(sandbox, dir, 'add', '-A');
  git(sandbox, dir, 'commit', '-qm', 'base');
  return dir;
}
/** Another home folder for this variant (HOME), holding the same claude. */
async function otherHome(sandbox, name) {
  const home = path.join(sandbox.root, name);
  await mkdir(path.join(home, '.local', 'bin'), { recursive: true });
  await symlink(path.join(sandbox.home, '.local', 'bin', 'claude'), path.join(home, '.local', 'bin', 'claude')).catch(() => {});
  return home;
}

const allow = { permissions: { allow: ['Bash(npm test)', 'Read'], additionalDirectories: ['/tmp'] } };
const runs = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'true' }] }] }, env: { PROBE_VALUE: '1' } };
const mcp = { mcpServers: { probe: { command: 'true' } } };
const repoSub = async (s, name, files) => { const dir = path.join(await repo(s, path.join(s.root, name), files), 'packages', 'app'); await mkdir(dir, { recursive: true }); return dir; };
async function worktrees(s, name) {
  const main = await repo(s, path.join(s.root, `${name}-main`));
  git(s, main, 'worktree', 'add', '-q', '-b', 'feature', path.join(s.root, `${name}-linked`));
  return { main, linked: path.join(s.root, `${name}-linked`) };
}
async function homeRepo(s, name) {
  const home = await otherHome(s, name);
  await repo(s, home, { '.gitignore': '.local/\n' });
  await mkdir(path.join(home, 'projects', 'app'), { recursive: true });
  return home;
}
/** `folder` returns the cwd, or { cwd, home } for another HOME. Sizes default to 120×40 (Lectern's panes). */
const allVariants = [
  { id: 'plain', folder: s => folder(path.join(s.root, 'plain')) },
  { id: 'repo-root', folder: s => repo(s, path.join(s.root, 'repo-root')) },
  { id: 'repo-sub', folder: s => repoSub(s, 'repo-sub') },
  { id: 'home', folder: s => s.home },
  { id: 'home-repo', folder: async s => { const home = await homeRepo(s, 'home-repo'); return { cwd: home, home }; } },
  { id: 'home-repo-sub', folder: async s => { const home = await homeRepo(s, 'home-repo-sub'); return { cwd: path.join(home, 'projects', 'app'), home }; } },
  { id: 'worktree-main', folder: async s => (await worktrees(s, 'wt-a')).main },
  { id: 'worktree-linked', folder: async s => (await worktrees(s, 'wt-b')).linked },
  { id: 'warnings', folder: s => folder(path.join(s.root, 'warnings'), { '.claude/settings.json': allow }) },
  { id: 'warnings-repo-sub', folder: s => repoSub(s, 'warnings-repo', { '.claude/settings.json': allow }) },
  { id: 'runs-mcp', folder: s => folder(path.join(s.root, 'runs-mcp'), { '.claude/settings.json': runs, '.mcp.json': mcp }) },
  { id: 'narrow-80', cols: 80, folder: s => folder(path.join(s.root, 'narrow-80')) },
  { id: 'narrow-50', cols: 50, folder: s => folder(path.join(s.root, 'narrow-50')) },
  { id: 'narrow-repo-sub-60', cols: 60, folder: s => repoSub(s, 'narrow-repo') },
  { id: 'short-24', rows: 24, folder: s => folder(path.join(s.root, 'short-24')) },
  { id: 'short-16', rows: 16, folder: s => folder(path.join(s.root, 'short-16')) },
  { id: 'short-12', rows: 12, folder: s => folder(path.join(s.root, 'short-12')) },
  { id: 'short-8', rows: 8, folder: s => folder(path.join(s.root, 'short-8')) },
  { id: 'short-warnings-20', rows: 20, folder: s => folder(path.join(s.root, 'short-warnings'), { '.claude/settings.json': allow }) },
  { id: 'flags-repo-root', flags: true, folder: s => repo(s, path.join(s.root, 'flags-repo-root')) },
  { id: 'flags-repo-sub', flags: true, folder: s => repoSub(s, 'flags-repo-sub') },
  { id: 'flags-home-repo-sub', flags: true, folder: async s => { const home = await homeRepo(s, 'flags-home'); return { cwd: path.join(home, 'projects', 'app'), home }; } },
  { id: 'flags-worktree-linked', flags: true, folder: async s => (await worktrees(s, 'wt-c')).linked },
  { id: 'flags-worktree-main', flags: true, folder: async s => (await worktrees(s, 'wt-d')).main },
  { id: 'flags-short-repo-sub-16', flags: true, rows: 16, folder: s => repoSub(s, 'flags-short-repo') },
  // Short windows: where the repository block turns into a heading, and where Yes goes.
  { id: 'short-10', rows: 10, folder: s => folder(path.join(s.root, 'short-10')) },
  { id: 'short-repo-sub-12', rows: 12, folder: s => repoSub(s, 'short-repo-12') },
  { id: 'short-repo-sub-10', rows: 10, folder: s => repoSub(s, 'short-repo-10') },
  { id: 'short-home-repo-sub-16', rows: 16, folder: async s => { const home = await homeRepo(s, 'short-home'); return { cwd: path.join(home, 'projects', 'app'), home }; } },
  { id: 'short-worktree-linked-16', rows: 16, folder: async s => (await worktrees(s, 'wt-s')).linked },
  { id: 'narrow-30', cols: 30, folder: s => folder(path.join(s.root, 'n30')) },
  { id: 'long-path', folder: s => folder(path.join(s.root, 'long-' + 'x'.repeat(60), 'y'.repeat(60))) },
  // Worktrees whose repository is bare, and a folder whose .git file names another worktree's entry.
  { id: 'bare-worktree', folder: async s => {
    const source = await repo(s, path.join(s.root, 'bare-source')), bare = path.join(s.root, 'bare.git');
    git(s, s.root, 'clone', '-q', '--bare', source, bare);
    git(s, bare, 'worktree', 'add', '-q', '-b', 'feature', path.join(s.root, 'bare-wt'));
    return path.join(s.root, 'bare-wt');
  } },
  { id: 'forged-worktree', folder: async s => {
    const { linked } = await worktrees(s, 'wt-f'), forged = await folder(path.join(s.root, 'wt-f-forged'));
    await writeFile(path.join(forged, '.git'), await readFile(path.join(linked, '.git'), 'utf8'));
    return forged;
  } },
  // Settings in the folder itself, inside a repository; each kind of setting the prompt warns about.
  { id: 'warnings-in-repo-sub', folder: async s => { const dir = await repoSub(s, 'warn-in-repo'); await folder(dir, { '.claude/settings.json': allow }); return dir; } },
  { id: 'hooks-only', folder: s => folder(path.join(s.root, 'hooks-only'), { '.claude/settings.json': { hooks: runs.hooks } }) },
  { id: 'env-only', folder: s => folder(path.join(s.root, 'env-only'), { '.claude/settings.json': { env: runs.env } }) },
  { id: 'helpers', folder: s => folder(path.join(s.root, 'helpers'), { '.claude/settings.json': { apiKeyHelper: 'true', headersHelper: 'true' } }) },
  { id: 'automemory', folder: s => folder(path.join(s.root, 'automemory'), { '.claude/settings.json': { autoMemoryDirectory: '/tmp/probe-memory' } }) },
  { id: 'mcp-only', folder: s => folder(path.join(s.root, 'mcp-only'), { '.mcp.json': mcp }) },
  { id: 'everything', folder: s => folder(path.join(s.root, 'everything'), { '.claude/settings.json': { ...allow, ...runs, headersHelper: 'true' }, '.mcp.json': mcp }) },
  // Shorter still, and a long prompt (settings warnings and a repository) in short windows.
  ...[7, 6, 5, 4].map(rows => ({ id: `short-${rows}`, rows, folder: s => folder(path.join(s.root, `short-${rows}`)) })),
  ...[24, 20, 16, 12].map(rows => ({ id: `short-everything-repo-${rows}`, rows, folder: async s => {
    const dir = await repoSub(s, `tall-${rows}`);
    return folder(dir, { '.claude/settings.json': { ...allow, ...runs }, '.mcp.json': mcp });
  } })),
  // 2.1.347's one-line warnings ("This folder adds agents", …), alone and together.
  { id: 'agents', folder: s => folder(path.join(s.root, 'agents'), { '.claude/agents/probe.md': '---\nname: probe\ndescription: Probe agent\n---\nProbe.\n' }) },
  { id: 'skills', folder: s => folder(path.join(s.root, 'skills'), { '.claude/skills/probe/SKILL.md': '---\nname: probe\ndescription: Probe skill\n---\nProbe.\n' }) },
  { id: 'plugins', folder: s => folder(path.join(s.root, 'plugins'), { '.claude/settings.json': { enabledPlugins: { 'probe@probe-market': true } } }) },
  { id: 'mcp-approve', folder: s => folder(path.join(s.root, 'mcp-approve'), { '.claude/settings.json': { enableAllProjectMcpServers: true }, '.mcp.json': mcp }) },
  { id: 'one-liners', folder: s => folder(path.join(s.root, 'one-liners'), {
    '.claude/settings.json': { autoMemoryDirectory: '/tmp/probe-memory', enabledPlugins: { 'probe@probe-market': true }, enableAllProjectMcpServers: true },
    '.claude/agents/probe.md': '---\nname: probe\ndescription: Probe agent\n---\nProbe.\n', '.mcp.json': mcp }) },
  // The folder trusted before, its repository not.
  { id: 'repo-sub-trusted-self', trust: cwd => [cwd], folder: s => repoSub(s, 'trusted-self') },
];
const only = (option('--variants') ?? '').split(',').filter(Boolean);
const variants = only.length ? allVariants.filter(variant => only.includes(variant.id)) : allVariants;

const tidy = screen => screen.split('\n').map(row => row.trimEnd()).join('\n').replace(/\n+$/, '');
const composerReady = screen => /^❯\s*$/m.test(screen) && /^\s*─{20,}/m.test(screen) && !/Accessing workspace|Trust this (?:folder|repository)\?/.test(screen);
const settled = screen => /to confirm/i.test(screen) || /window taller/.test(screen) || composerReady(screen);
/** Distinct screens until `until(screen)` held for `still` ms, or the time runs out. */
async function sample(sandbox, pane, ms, until, still = 1200) {
  const frames = [];
  let since = 0;
  for (const end = Date.now() + ms; Date.now() < end;) {
    const screen = tidy(sandbox.capture(pane));
    if (screen && frames.at(-1) !== screen) { frames.push(screen); since = Date.now(); }
    if (until(screen) && Date.now() - since >= still) break;
    await delay(200);
  }
  return frames;
}
/** The keys that move the focus onto the first "Yes" option, by the screen's own marker. */
function yesKeys(screen) {
  const rows = screen.split('\n').map(row => row.trim());
  const options = rows.map((row, index) => ({ index, row, match: /^(❯\s*)?(?:\d+\.\s*)?((?:Yes|No)\b.*)$/.exec(row) })).filter(item => item.match);
  const yes = options.findIndex(item => item.match[2].startsWith('Yes')), focused = options.findIndex(item => item.match[1]);
  if (yes < 0 || focused < 0) return undefined;
  return Array(Math.abs(yes - focused)).fill(yes > focused ? 'Down' : 'Up');
}
function launch(sandbox, variant, cwd, env) {
  const settings = JSON.stringify({ promptSuggestionEnabled: false, enableWorkflows: true });
  const quote = arg => `'${arg.replaceAll("'", "'\\''")}'`;
  const command = 'exec ' + [path.join(sandbox.home, '.local', 'bin', 'claude'), '--settings', settings].map(quote).join(' ');
  const name = `lectern-trust-${variant.id}-${Date.now() % 100000}`;
  sandbox.tmux('new-session', '-d', '-s', name, '-x', String(variant.cols ?? 120), '-y', String(variant.rows ?? 40), '-c', cwd,
    ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), command);
  return sandbox.tmux('list-panes', '-t', name, '-F', '#{pane_id}').trim();
}
/** `--lectern` (run with `npx tsx`): answer the prompt the way the app does, through NativeDirectoryTrust
 * (src/backend/native-trust.ts) over this pane: read it, then choose Yes; a prompt the window is too short
 * for (`blocked`) must refuse Yes without a key and then take No. Records the snapshot, keys and result. */
async function answerWithLectern({ NativeDirectoryTrust }, sandbox, pane, cwd) {
  const engine = new NativeDirectoryTrust(), keys = [], context = { workspaceId: 'probe', sessionId: 'probe', targetKey: 'probe' };
  const driver = {
    async inspect() {
      const active = sandbox.tmux('list-panes', '-a', '-F', '#{pane_id}').split('\n').includes(pane);
      return { paneId: active ? pane : undefined, active, viewport: active ? sandbox.capture(pane) : '', cwdAliases: [cwd] };
    },
    async key(key, paneId) { keys.push(key); sandbox.tmux('send-keys', '-t', paneId, key); },
  };
  const snapshot = await engine.get(driver, context);
  if (!snapshot) return { snapshot: null, keys };
  const answer = decision => engine.respond(driver, context, snapshot.token, decision).catch(error => ({ error: error.message }));
  const record = { snapshot: { ...snapshot, token: undefined, observedAt: undefined }, keys };
  if (snapshot.blocked) {
    record.trustRefused = await answer('trust');
    record.keysAfterRefusal = keys.length;
    record.response = await answer('exit');
  } else record.response = await answer('trust');
  return record;
}
const lectern = args.includes('--lectern') ? await import('../../src/backend/native-trust.ts') : undefined;

/** Top-level config keys whose value changed, and the projects entries that did. */
function configChanges(before, after) {
  const changes = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (key === 'projects' || JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
    if (/^(numStartups|tipsHistory|cachedChangelog|changelogLastFetched|userID|firstStartTime|lastPlanModeUse|memoryUsageCount|promptQueueUseCount|lastGracefulShutdown)$/.test(key)) continue;
    changes[key] = after[key] ?? null;
  }
  const projects = {};
  for (const [dir, entry] of Object.entries(after.projects ?? {})) {
    const old = before.projects?.[dir] ?? {};
    const keys = Object.keys(entry).filter(key => /trust|Trust|repo|worktree|home/i.test(key) && JSON.stringify(entry[key]) !== JSON.stringify(old[key]));
    if (keys.length) projects[dir] = Object.fromEntries(keys.map(key => [key, entry[key]]));
  }
  return { ...changes, projects };
}

for (const version of versions) {
  const dir = path.join(output, version);
  await mkdir(dir, { recursive: true });
  const binary = await ensureVersion(version, { log: line => console.log(line) });
  const api = await startFakeApi({ logFile: path.join(dir, 'fake-api.jsonl') });
  const sandbox = await createSandbox({ version, binary, api });
  const result = { version, root: sandbox.root, home: sandbox.home, variants: {} };
  const configFile = path.join(sandbox.config, '.claude.json');
  try {
    const configText = await readFile(configFile, 'utf8');
    for (const variant of variants) {
      console.log(`${version} · ${variant.id}`);
      const made = await variant.folder(sandbox), cwd = typeof made === 'string' ? made : made.cwd;
      const env = { ...sandbox.env, ...(made.home ? { HOME: made.home } : {}) };
      const config = JSON.parse(configText);
      if (variant.flags) {
        config.cachedGrowthBookFeatures = { ...FLAGS };
        config.cachedExperimentFeatures = { ...FLAGS };
        env.CLAUDE_INTERNAL_FC_OVERRIDES = JSON.stringify(FLAGS);
        delete env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC;
      }
      for (const trusted of variant.trust?.(cwd) ?? []) config.projects[trusted] = { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true };
      await writeFile(configFile, JSON.stringify(config, null, 2));
      const before = JSON.parse(await readFile(configFile, 'utf8'));
      const record = { cwd, home: env.HOME, cols: variant.cols ?? 120, rows: variant.rows ?? 40, flags: !!variant.flags };
      const pane = launch(sandbox, variant, cwd, env);
      record.frames = await sample(sandbox, pane, 15_000, settled);
      record.prompt = record.frames.at(-1) ?? '';
      record.promptAnsi = sandbox.tmux('capture-pane', '-p', '-e', '-t', pane);
      // A short window's prompt starts above it: what scrolled into tmux's history.
      if (variant.rows) record.history = tidy(sandbox.tmux('capture-pane', '-p', '-S', '-200', '-t', pane));
      if (/window taller/.test(record.prompt)) {
        // What a taller window then shows.
        sandbox.tmux('resize-window', '-t', pane, '-y', '40');
        record.afterResize = await sample(sandbox, pane, 8_000, settled);
        record.prompt = record.afterResize.at(-1) ?? record.prompt;
      }
      const keys = /to confirm/i.test(record.prompt) ? yesKeys(record.prompt) : undefined;
      if (lectern) {
        record.lectern = await answerWithLectern(lectern, sandbox, pane, cwd);
        record.after = [tidy(sandbox.capture(pane))];
      } else if (keys) {
        record.keys = [...keys, 'Enter'];
        for (const key of keys) { sandbox.tmux('send-keys', '-t', pane, key); await delay(400); }
        record.focusedYes = tidy(sandbox.capture(pane));
        sandbox.tmux('send-keys', '-t', pane, 'Enter');
        record.after = await sample(sandbox, pane, 10_000, composerReady, 800);
        record.afterReady = composerReady(record.after.at(-1) ?? '');
      }
      sandbox.tmux('kill-session', '-t', pane);
      await delay(600);
      record.configChanges = configChanges(before, JSON.parse(await readFile(configFile, 'utf8').catch(() => '{}')));
      await writeFile(configFile, configText);
      result.variants[variant.id] = record;
    }
  } finally {
    result.leftovers = await sandbox.close();
    result.external = api.external.map(entry => entry.host);
    await api.close();
    await writeFile(path.join(dir, 'probe.json'), JSON.stringify(result, null, 2));
  }
  for (const [id, record] of Object.entries(result.variants)) {
    const options = record.prompt.split('\n').filter(row => /^\s*(❯\s*)?(\d+\.\s*)?(Yes|No)\b/.test(row)).map(row => row.trim()).join(' | ');
    const answered = record.lectern ? ` lectern=${JSON.stringify({ keys: record.lectern.keys, blocked: record.lectern.snapshot?.blocked, reach: record.lectern.snapshot?.reach?.kind, refused: record.lectern.trustRefused?.error, response: record.lectern.response })}` : '';
    console.log(`${version} ${id}: ${options || record.prompt.split('\n').filter(Boolean).at(-1)} → ${JSON.stringify(record.configChanges.projects)}${answered}`);
  }
}
