// The offline Codex test bed (scripts/codex-matrix/): a real Codex CLI TUI in the sandbox against the loopback fake, in
// both sign-ins, started as Lectern starts it (--no-daemon, settings by -c). One message gets the scripted reply on the
// screen and in the rollout; /status shows the quota shapes the fake reports; nothing gets past the proxy and nothing
// is left running. Skipped where codex is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { DEMO_PLANS } from '../scripts/codex-matrix/plans.mjs';
import { QUOTAS, type Quota } from '../scripts/codex-matrix/fake-codex.mjs';
import { codexIdle, codexSandbox, readJsonl, type CodexSignIn } from '../scripts/codex-matrix/sandbox.mjs';
import { codexWorld, skipWithoutCodex, until } from './helpers/codex-sandbox';

// Hosts Codex 0.177.3 asks for on its own at every start (testing.md §6): the announcement tip, and with a custom
// provider the plugin catalog sync (git, the GitHub API, chatgpt.com). The proxy refuses them, so a new one is safe
// and only warned about (::warning:: on CI) for someone to look at; what fails is a connection past the proxy.
const REFUSED: Record<CodexSignIn, string[]> = {
  provider: ['raw.githubusercontent.com:443', 'github.com:443', 'api.github.com:443', 'chatgpt.com:443'],
  chatgpt: ['raw.githubusercontent.com:443'],
};
const STATUS_LINE = 'tui.status_line=["model-with-reasoning","thread-id"]';

const cases: { name: string; mode: CodexSignIn; quota: Quota | null; limits: RegExp[]; noLimits: RegExp[] }[] = [
  // A custom provider reads the quota from the x-codex-* headers of each answer.
  { name: 'custom provider', mode: 'provider', quota: QUOTAS.both, limits: [/5h limit:/, /Weekly limit:/], noLimits: [] },
  { name: 'custom provider without a quota', mode: 'provider', quota: QUOTAS.none, limits: [/Limits:\s+not available/], noLimits: [/5h limit:/, /Weekly limit:/] },
  { name: 'ChatGPT sign-in', mode: 'chatgpt', quota: QUOTAS.both, limits: [/5h limit:/, /Weekly limit:/], noLimits: [] },
  { name: 'ChatGPT sign-in with only a weekly window', mode: 'chatgpt', quota: QUOTAS.weekly, limits: [/Weekly limit:/], noLimits: [/5h limit:/] },
];

for (const { name, mode, quota, limits, noLimits } of cases) {
  test(`codex sandbox: ${name}`, { skip: skipWithoutCodex, timeout: 120_000 }, async () => {
    const world = await codexWorld({ mode, apply: false, fake: { plans: DEMO_PLANS, quota } });
    const { fake, sandbox } = world;
    const leaks: { pid: number; remote: string }[] = [];
    const watch = setInterval(() => leaks.push(...sandbox.connections() ?? []), 200);
    let cleaned = false;
    try {
      const pane = sandbox.start({ args: ['-c', STATUS_LINE] });
      await sandbox.waitScreen(codexIdle, { target: pane, what: 'the input box' });
      await sandbox.send('hello cx:demo', { target: pane });
      const replied = await sandbox.waitScreen(screen => screen.includes('• Hello from the fake model.') && codexIdle(screen), { target: pane, what: 'the reply' });

      const turn = fake.requests.find(entry => entry.kind === 'main' && entry.plan === 'demo');
      assert.ok(turn, 'the fake answered the turn');
      assert.equal(turn.model, 'gpt-fake');
      assert.equal(turn.effort, 'medium');
      if (mode === 'chatgpt') {
        // Through the proxy to "chatgpt.com" (TLS ended with the sandbox's CA), zstd bodies, the WebSocket refused.
        assert.equal(turn.host, 'chatgpt.com');
        assert.equal(turn.encoding, 'zstd');
        assert.equal(turn.auth, 'Bearer');
        assert.ok(fake.others.some(entry => entry.websocket), 'Codex tried the Responses WebSocket first');
        assert.ok(fake.others.some(entry => /\/wham\/accounts\/check$/.test(entry.path ?? '')), 'the workspace check');
      } else assert.equal(turn.encoding, undefined);
      // Codex asks for the title beside the turn: a slow machine can have the reply first (CI).
      await until(() => fake.requests.some(entry => entry.kind === 'title') || undefined, 'the thread title request');

      // The rollout: session_meta, the reply, the turn's end.
      const [file] = await until(() => sandbox.rollouts().length ? sandbox.rollouts() : undefined, 'a rollout file');
      const records = await until(() => {
        const lines = readJsonl(file);
        return lines.some(line => line.type === 'event_msg' && line.payload?.type === 'task_complete') ? lines : undefined;
      }, 'task_complete in the rollout');
      const meta = records.find(line => line.type === 'session_meta')?.payload;
      assert.match(meta?.id ?? '', /^[0-9a-f-]{36}$/);
      assert.ok(records.some(line => line.type === 'response_item' && line.payload?.role === 'assistant'
        && JSON.stringify(line.payload.content).includes('Hello from the fake model.')), 'the reply in the rollout');
      // The -c setting took: the status line shows the thread id.
      assert.ok(replied.includes(meta.id), `the status line names the thread ${meta.id}`);

      sandbox.tmux('send-keys', '-t', pane, '-l', '/status');
      await sandbox.waitScreen(screen => screen.includes('› /status'), { target: pane, what: '/status in the box' });
      sandbox.tmux('send-keys', '-t', pane, 'Enter');
      const status = await sandbox.waitScreen(screen => /Session status/.test(screen) && /Context window:/.test(screen)
        && limits.every(line => line.test(screen)), { target: pane, timeout: 15_000, what: '/status with its limits' });
      for (const line of noLimits) assert.doesNotMatch(status, line);
      if (mode === 'chatgpt') {
        assert.ok(fake.others.some(entry => /\/wham\/usage$/.test(entry.path ?? '')), 'the quota from /wham/usage');
        sandbox.tmux('send-keys', '-t', pane, 'Right');
        await new Promise(resolve => setTimeout(resolve, 300));
        sandbox.tmux('send-keys', '-t', pane, 'Right');
        await sandbox.waitScreen(screen => /Account:\s+tester@example\.com \(Plus\)/.test(screen), { target: pane, timeout: 10_000, what: 'the account on the Session tab' });
      }
      sandbox.tmux('send-keys', '-t', pane, 'Escape');

      // Nothing past the proxy: no connection left loopback. Hosts the proxy refused that are not on the known list
      // are only reported.
      const refused = [...new Set(fake.external.map(entry => entry.target))];
      const unexpected = refused.filter(target => !REFUSED[mode].includes(target!));
      if (unexpected.length) console.warn(`${process.env.GITHUB_ACTIONS ? '::warning::' : ''}Codex ${mode} asked for outside hosts not on the known list (refused by the proxy): ${unexpected.join(', ')}`);
      assert.deepEqual(fake.unknown.map(entry => `${entry.method} ${entry.path}`), []);
      clearInterval(watch);
      assert.deepEqual(leaks, []);

      const root = sandbox.root;
      cleaned = true;
      assert.deepEqual(await world.cleanup(), [], 'codex exited with its tmux server');
      assert.equal(existsSync(root), false);
    } finally {
      clearInterval(watch);
      if (!cleaned) await world.cleanup();
    }
  });
}

// As a Backend test runs it: the sandbox's variables over process.env, codex started by plain `codex` in an isolated
// tmux server (which inherits them), stopped by codexWorld's cleanup.
test('codex sandbox: codex in an isolated tmux server with the environment applied', { skip: skipWithoutCodex, timeout: 120_000 }, async () => {
  const world = await codexWorld({ tmux: 'cxworld', fake: { plans: DEMO_PLANS } });
  const { fake, sandbox, tmux } = world;
  let cleaned = false;
  try {
    assert.equal(process.env.CODEX_HOME, sandbox.codexHome);
    tmux!.tmux('new-session', '-d', '-s', 'lectern-cx', '-x', '160', '-y', '50', '-c', sandbox.work, 'codex --no-daemon');
    const screen = () => tmux!.tmux('capture-pane', '-p', '-t', 'lectern-cx');
    await until(() => codexIdle(screen()) || undefined, 'the input box', 30_000);
    tmux!.tmux('send-keys', '-t', 'lectern-cx', '-l', 'hi there cx:tool');
    await until(() => screen().includes('› hi there cx:tool') || undefined, 'the typed text');
    await new Promise(resolve => setTimeout(resolve, 200));
    tmux!.tmux('send-keys', '-t', 'lectern-cx', 'Enter');
    // The shell command ran in Codex's own sandbox (its helper links exist: CODEX_HOME is outside TMPDIR).
    await until(() => /The command printed: .*hi-from-tool/s.test(screen()) || undefined, 'the tool reply', 30_000);
    assert.equal(fake.requests.filter(entry => entry.plan === 'tool').length, 2);
    assert.match(sandbox.rollouts()[0] ?? '', new RegExp(`^${sandbox.codexHome}/sessions/`));
    cleaned = true;
    assert.deepEqual(await world.cleanup(), []);
    assert.notEqual(process.env.CODEX_HOME, sandbox.codexHome);
  } finally {
    if (!cleaned) await world.cleanup();
  }
});

test('codex sandbox: the config turns off what phones home, apply() undoes itself', { skip: process.platform === 'win32' && 'not on Windows' }, async () => {
  const { startFakeCodex } = await import('../scripts/codex-matrix/fake-codex.mjs');
  const fake = await startFakeCodex();
  // Any executable stands in for codex: nothing runs it here.
  const sandbox = codexSandbox({ fake, binary: process.execPath, features: { default_mode_request_user_input: true } });
  const before = { ...process.env };
  try {
    const config = readFileSync(sandbox.configFile, 'utf8');
    for (const line of ['check_for_update_on_startup = false', 'cli_auth_credentials_store = "file"', 'metrics_exporter = "none"',
      'daemon_auto_start = false', 'daemon_updates = false', 'system_proxy_fallback = false', 'default_mode_request_user_input = true',
      `[projects.${JSON.stringify(sandbox.work)}]`, `base_url = "${fake.url}/v1"`]) assert.ok(config.includes(line), line);
    assert.match(config, /\[analytics\]\nenabled = false/);
    assert.match(config, /\[feedback\]\nenabled = false/);
    // The work folder is inside the sandbox, the CODEX_HOME outside its TMPDIR (Codex's helper links need that).
    assert.ok(!sandbox.codexHome.startsWith(sandbox.env.TMPDIR + '/'));
    process.env.OPENAI_API_KEY = 'sk-host';
    process.env.CODEX_SQLITE_HOME = '/elsewhere';
    const host = { ...process.env };
    const restore = sandbox.apply();
    assert.equal(process.env.CODEX_HOME, sandbox.codexHome);
    assert.equal(process.env.HTTPS_PROXY, fake.url);
    assert.equal(process.env.OPENAI_API_KEY, undefined);
    assert.equal(process.env.CODEX_SQLITE_HOME, undefined);
    assert.ok(process.env.PATH!.startsWith(`${sandbox.bin}:`));
    restore();
    assert.deepEqual({ ...process.env }, host);
    const folder = sandbox.folder('other');
    assert.ok(readFileSync(sandbox.configFile, 'utf8').includes(`[projects.${JSON.stringify(folder)}]`));
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
    await sandbox.remove();
    await fake.close();
  }
});

test('codex sandbox: CI compares the installed Codex with TESTED_CODEX', async () => {
  const { TESTED_CODEX } = await import('../src/shared/host-tools');
  const source = readFileSync(new URL('../src/shared/host-tools.ts', import.meta.url), 'utf8');
  // The line ci.yml's sed reads (a reformatted constant would silence the warning).
  assert.ok(source.includes(`\nexport const TESTED_CODEX = '${TESTED_CODEX}';\n`));
  assert.match(TESTED_CODEX, /^\d+\.\d+\.\d+$/);
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.ok(ci.includes(String.raw`sed -n "s/^export const TESTED_CODEX = '\(.*\)';$/\1/p" src/shared/host-tools.ts`));
  assert.ok(ci.includes('npm install -g --prefer-online --prefix "$RUNNER_TEMP/codex" @openai/codex@latest'));
  // Installed until it runs: a new release can be latest before its platform package is out.
  assert.ok(ci.includes('"$RUNNER_TEMP/codex/bin/codex" --version && return 0'));
});
