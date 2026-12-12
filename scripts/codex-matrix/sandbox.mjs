// An isolated world for a real Codex CLI against the loopback fake (fake-codex.mjs): its own HOME, CODEX_HOME and
// TMPDIR; config.toml points the model at the fake, turns off the update check, analytics, metrics, feedback and the
// background daemon (unless asked for), and trusts the working folder; every other host goes to the fake as the
// HTTP(S) proxy, which refuses it (fake.external). Two sign-ins:
// - 'provider' (default): a custom Responses provider (`model_provider = "fake"`) with an API key from the environment;
// - 'chatgpt': the built-in openai provider signed in with a forged ChatGPT auth.json (the structure of
//   codex-rs/login/src/auth/storage.rs:53 AuthDotJson; unsigned JWTs with made-up claims, no real credential); the
//   fake ends TLS for chatgpt.com as the HTTPS proxy with a throwaway CA (CODEX_CA_CERTIFICATE) and serves inference,
//   the model catalog, the workspace check and the quota (/status, x-codex-* headers).
// Nothing here reads or writes the real ~/.codex. Codex 0.177.3; see research/testing.md for the evidence.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPrivateTmux } from '../fixtures/private-tmux.mjs';

export const API_KEY_ENV = 'CODEX_FAKE_API_KEY';
const SYSTEM_PATH = ['/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin', '/opt/homebrew/bin'];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The codex to test: CODEX_BIN, else `codex` on PATH, else npm's global install (the npm launcher bin/codex.js). */
export function findCodex(env = process.env) {
  if (env.CODEX_BIN && existsSync(env.CODEX_BIN)) return env.CODEX_BIN;
  try {
    const found = execFileSync('sh', ['-c', 'command -v codex'], { env, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    if (found) return found;
  } catch { /* not on PATH */ }
  try {
    const root = execFileSync('npm', ['root', '-g'], { env, stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 }).toString().trim();
    const launcher = path.join(root, '@openai', 'codex', 'bin', 'codex.js');
    if (root && existsSync(launcher)) return launcher;
  } catch { /* no npm */ }
  return undefined;
}

/** `codex --version` of a binary ("codex-cli 0.177.3" → "0.177.3"), run with the sandbox's environment if given. */
export function codexVersion(binary = findCodex(), env) {
  if (!binary) return undefined;
  try {
    const line = execFileSync(binary, ['--version'], { env: env ?? process.env, stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 }).toString().trim();
    return /(\d+\.\d+\.\d+(?:-[\w.]+)?)/.exec(line)?.[1];
  } catch { return undefined; }
}

/** An unsigned JWT (`alg: none`): Codex only decodes the claims (login/src/token_data.rs), as its own fixtures do
 * (app-server/tests/common/auth_fixtures.rs:142). */
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
export const fakeJwt = claims => `${b64({ alg: 'none', typ: 'JWT' })}.${b64(claims)}.${Buffer.from('fake-signature').toString('base64url')}`;

/** A forged ChatGPT sign-in (auth.json, with cli_auth_credentials_store = "file"). The access token expires in a year
 * and last_refresh is now, so Codex does not refresh (login/src/auth/manager.rs:3765); a refresh would go to the fake
 * (CODEX_REFRESH_TOKEN_URL_OVERRIDE), which answers 400. */
export function chatgptAuth({ plan = 'plus', email = 'tester@example.com', account = 'fake-account', user = 'fake-user' } = {}) {
  const exp = Math.floor(Date.now() / 1000) + 365 * 86400;
  const auth = { chatgpt_plan_type: plan, chatgpt_user_id: user, user_id: user, chatgpt_account_id: account };
  return {
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    tokens: {
      id_token: fakeJwt({ email, exp, 'https://api.openai.com/profile': { email }, 'https://api.openai.com/auth': auth }),
      access_token: fakeJwt({ exp, 'https://api.openai.com/auth': { chatgpt_account_id: account, chatgpt_account_user_id: `${user}__${account}` } }),
      refresh_token: 'fake-refresh-token',
      account_id: account,
    },
    last_refresh: new Date().toISOString(),
  };
}

/** A TOML basic string. */
export const tomlString = value => JSON.stringify(String(value));
/** config.toml. `fakeUrl`: the fake's origin; `trusted`: folders with a trust entry (no trust dialog there);
 * `catalog`: model_catalog_json (the custom provider's model list: Codex never asks it for /models); `daemon`: let the
 * TUI start its shared background app-server (default off; Lectern starts its sessions with --no-daemon anyway);
 * `features`: more [features] entries (e.g. `{ default_mode_request_user_input: true }`); `extra`: more TOML appended
 * verbatim, after every table (e.g. `[tools.update_plan]\nenabled = true`). */
export function configToml({ mode = 'provider', fakeUrl, model = 'gpt-fake', effort = 'medium', trusted = [], catalog, daemon = false, features = {}, extra = '' }) {
  const lines = [
    `model = ${tomlString(model)}`,
    `model_reasoning_effort = ${tomlString(effort)}`,
    // The GitHub / npm / Homebrew version check at TUI start (tui/src/updates.rs:28).
    'check_for_update_on_startup = false',
    // Credentials only in CODEX_HOME/auth.json, never the system keyring.
    'cli_auth_credentials_store = "file"',
  ];
  // 'chatgpt': the real https://chatgpt.com/backend-api/ and its /codex inference route, reached through the fake as
  // the HTTPS proxy. A plain http chatgpt_base_url fails at startup (workspace routing wants an https origin).
  if (mode === 'chatgpt') lines.push('forced_login_method = "chatgpt"');
  else {
    lines.push('model_provider = "fake"');
    if (catalog) lines.push(`model_catalog_json = ${tomlString(catalog)}`);
  }
  lines.push('', '[analytics]', 'enabled = false', '', '[feedback]', 'enabled = false', '',
    // Statsig metrics to ab.chatgpt.com by default (otel/src/config.rs:12).
    '[otel]', 'metrics_exporter = "none"', '',
    // daemon_updates: the daemon's self-update fetches https://chatgpt.com/codex/install.sh (update_loop.rs:75).
    // system_proxy_fallback: bootstrap requests retry with the system (PAC) proxy after a failure (client.rs:467).
    '[features]', `daemon_auto_start = ${!!daemon}`, 'daemon_updates = false', 'system_proxy_fallback = false',
    ...Object.entries(features).map(([key, value]) => `${key} = ${typeof value === 'string' ? tomlString(value) : value}`), '',
    // /tmp out of the writable roots (TMPDIR, the sandbox's own, stays): the Linux sandbox (bubblewrap) makes an empty
    // mount target for the protected .git of each writable root and removes it when the command ends, but Codex stops
    // commands with SIGKILL (a background terminal at /quit, /stop, an interrupt), and an empty /tmp/.git is left
    // behind: then every folder under /tmp is in a "repository" and Claude Code asks to trust it (foreground-shell-e2e
    // after the Codex tests in CI). linux-sandbox/src/bwrap.rs, utils/pty/src/process_group.rs.
    '[sandbox_workspace_write]', 'exclude_slash_tmp = true', '');
  if (mode !== 'chatgpt') {
    lines.push('[model_providers.fake]', 'name = "Fake"', `base_url = ${tomlString(`${fakeUrl}/v1`)}`, 'wire_api = "responses"',
      `env_key = ${tomlString(API_KEY_ENV)}`, 'request_max_retries = 1', 'stream_max_retries = 1', 'stream_idle_timeout_ms = 60000', '');
  }
  for (const folder of trusted) lines.push(...trustEntry(folder));
  return lines.join('\n') + (extra ? `\n${extra.trimEnd()}\n` : '');
}
const trustEntry = folder => [`[projects.${tomlString(folder)}]`, 'trust_level = "trusted"', ''];

/** Hosts the fake stands in for in the 'chatgpt' sign-in (it ends their TLS as the HTTPS proxy): Codex insists on an
 * https origin for ChatGPT workspace routing (app-server/src/request_processors/account_processor/
 * workspace_routing.rs:643). Codex's own harness does the same (core/tests/common/runtime_auth.rs:76). */
export const CHATGPT_HOSTS = ['chatgpt.com', 'ab.chatgpt.com', 'auth.openai.com', 'api.openai.com'];

/** A throwaway CA and a certificate for `hosts` signed by it (openssl), in a new directory (`dir`). `{ key, cert,
 * hosts }` go to startFakeCodex's `tls`, `ca` (a path) to the sandbox (CODEX_CA_CERTIFICATE). */
export function codexCertificates(dir = mkdtempSync(path.join(os.tmpdir(), 'lectern-codex-ca-')), hosts = CHATGPT_HOSTS) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = name => path.join(dir, name);
  const openssl = (...args) => execFileSync('openssl', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  writeFileSync(file('ca.ext'), 'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n');
  writeFileSync(file('server.ext'), `basicConstraints=CA:FALSE\nsubjectAltName=${hosts.map(host => `DNS:${host}`).join(',')}\nextendedKeyUsage=serverAuth\nkeyUsage=critical,digitalSignature,keyEncipherment\n`);
  openssl('genrsa', '-out', file('ca.key'), '2048');
  openssl('req', '-new', '-key', file('ca.key'), '-subj', '/CN=Lectern Codex test CA', '-out', file('ca.csr'));
  openssl('x509', '-req', '-in', file('ca.csr'), '-signkey', file('ca.key'), '-days', '2', '-extfile', file('ca.ext'), '-out', file('ca.pem'));
  openssl('genrsa', '-out', file('server.key'), '2048');
  openssl('req', '-new', '-key', file('server.key'), '-subj', `/CN=${hosts[0]}`, '-out', file('server.csr'));
  openssl('x509', '-req', '-in', file('server.csr'), '-CA', file('ca.pem'), '-CAkey', file('ca.key'), '-CAcreateserial', '-days', '2',
    '-extfile', file('server.ext'), '-out', file('server.pem'));
  return { dir, ca: file('ca.pem'), key: readFileSync(file('server.key')), cert: readFileSync(file('server.pem')), hosts };
}

/** Variables a host environment may carry that would change what the sandboxed Codex does (credentials, other
 * homes, base URLs, managed config, the TUI's tmux): apply() removes them. */
const FOREIGN_ENV = /^(?:OPENAI_|CODEX_|AZURE_OPENAI_|TMUX$|TMUX_PANE$|SSL_CERT_|REQUESTS_CA_BUNDLE$|NODE_EXTRA_CA_CERTS$)/;
const PROXY_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'];

/** Build the sandbox. `fake`: a started fake (startFakeCodex; with `tls` for 'chatgpt'); `binary`: the codex to run
 * (findCodex()). The root is under /tmp on macOS (a tmux socket under os.tmpdir() is too long there) and is resolved
 * to its physical path (Codex keys trust entries by it). TMPDIR is the sandbox's own `tmp`: Codex refuses to put its
 * helper links (apply_patch, codex-linux-sandbox) in a CODEX_HOME under the system temporary directory
 * (arg0/src/lib.rs:362, compared with std::env::temp_dir()), and then every sandboxed command fails.
 * Folders: `work` (trusted, a git repository) and `untrusted` (a git repository without a trust entry: Codex asks
 * about trust only inside a project). `catalog: false` leaves model_catalog_json out. */
export function codexSandbox({ fake, binary = findCodex(), mode = 'provider', root: given, model, effort, daemon = false, features, extra = '',
  plan = 'plus', email, account, catalog: useCatalog = true }) {
  if (!binary) throw new Error('codex is not installed (set CODEX_BIN)');
  if (!fake?.url) throw new Error('codexSandbox needs a started fake (startFakeCodex)');
  if (mode === 'chatgpt' && !fake.ca) throw new Error("the 'chatgpt' sign-in needs the fake started with `tls` (startFakeCodex({ tls: true }))");
  const base = process.platform === 'darwin' ? '/tmp' : os.tmpdir();
  const root = realpathSync(given ?? mkdtempSync(path.join(base, 'lectern-codex-')));
  const dirs = { home: 'home', codexHome: 'codex-home', work: 'work', untrusted: 'untrusted', tmp: 'tmp', bin: 'bin' };
  for (const [key, name] of Object.entries(dirs)) { dirs[key] = path.join(root, name); mkdirSync(dirs[key], { recursive: true, mode: 0o700 }); }
  const git = folder => {
    try { execFileSync('git', ['init', '-q', folder], { stdio: 'ignore', env: { PATH: SYSTEM_PATH.join(':'), HOME: dirs.home } }); } catch { /* no git */ }
  };
  git(dirs.work); git(dirs.untrusted);
  // bin/: the codex under test and the node its npm launcher (#!/usr/bin/env node) runs with.
  symlinkSync(realpathSync(binary), path.join(dirs.bin, 'codex'));
  symlinkSync(process.execPath, path.join(dirs.bin, 'node'));
  const catalog = path.join(dirs.codexHome, 'fake-models.json');
  writeFileSync(catalog, JSON.stringify({ models: fake.models ?? [] }, null, 2));
  const configFile = path.join(dirs.codexHome, 'config.toml');
  const trusted = new Set([dirs.work]);
  writeFileSync(configFile, configToml({ mode, fakeUrl: fake.url, model: model ?? fake.models?.[0]?.slug, effort, trusted: [...trusted],
    catalog: useCatalog ? catalog : undefined, daemon, features, extra }));
  if (mode === 'chatgpt') writeFileSync(path.join(dirs.codexHome, 'auth.json'), JSON.stringify(chatgptAuth({ plan, email, account }), null, 2), { mode: 0o600 });
  const proxies = Object.fromEntries(PROXY_KEYS.map(key => [key, fake.url]));
  /** The variables that make a Codex the sandbox's (for apply(): over a test process's environment). */
  const env = {
    HOME: dirs.home, CODEX_HOME: dirs.codexHome, TMPDIR: dirs.tmp,
    LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8',
    ...proxies, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
    // The app-server's remote control (a websocket to chatgpt.com) stays off.
    CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED: '1',
    ...(mode === 'chatgpt' ? { CODEX_CA_CERTIFICATE: fake.ca, CODEX_REFRESH_TOKEN_URL_OVERRIDE: `${fake.url}/oauth/token`, CODEX_REVOKE_TOKEN_URL_OVERRIDE: `${fake.url}/oauth/revoke` }
      : { [API_KEY_ENV]: 'sk-fake-codex-0000' }),
  };
  const user = (() => { try { return os.userInfo().username; } catch { return 'user'; } })();
  /** A whole environment built from nothing (no OPENAI_*, CODEX_* or TMUX from the host): for codex in the
   * sandbox's own tmux server (start()) and for `codex` commands run directly. */
  const launchEnv = {
    PATH: [dirs.bin, ...SYSTEM_PATH.filter(dir => existsSync(dir))].join(':'),
    USER: user, LOGNAME: user, SHELL: '/bin/bash', TERM: 'xterm-256color', TZ: process.env.TZ || 'UTC', ...env,
  };
  /** A trust entry for `folder` (appended to config.toml; Codex appends its own when the trust dialog is accepted). */
  const trust = folder => {
    const physical = realpathSync(folder);
    if (trusted.has(physical)) return;
    trusted.add(physical);
    appendFileSync(configFile, '\n' + trustEntry(physical).join('\n'));
  };
  /** A new folder under the root: a git repository (`git: false` for none), trusted unless `trusted: false`. */
  const folder = (name, { trusted: trustIt = true, git: repository = true } = {}) => {
    const where = path.join(root, name);
    mkdirSync(where, { recursive: true, mode: 0o700 });
    if (repository) git(where);
    if (trustIt) trust(where);
    return where;
  };
  /** Put the sandbox's variables over `target` (default process.env), drop the host's OPENAI_*, CODEX_* and TMUX*, and
   * put bin/ first on PATH (so `codex` is the one under test). Returns a function that puts everything back. */
  const apply = (target = process.env) => {
    const saved = new Map();
    const set = (key, value) => {
      if (!saved.has(key)) saved.set(key, Object.hasOwn(target, key) ? target[key] : undefined);
      if (value === undefined) delete target[key]; else target[key] = value;
    };
    for (const key of Object.keys(target)) if (FOREIGN_ENV.test(key) && !(key in env)) set(key, undefined);
    for (const [key, value] of Object.entries(env)) set(key, value);
    set('PATH', [dirs.bin, target.PATH].filter(Boolean).join(path.delimiter));
    return () => { for (const [key, value] of saved) if (value === undefined) delete target[key]; else target[key] = value; };
  };
  const rollouts = () => listFiles(path.join(dirs.codexHome, 'sessions')).filter(file => /\/rollout-[^/]*\.jsonl(?:\.zst)?$/.test(file)).sort();
  /** `codex <args>` run directly (not in tmux) with the sandbox's whole environment, e.g. `app-server daemon stop`. */
  const run = (args, options = {}) => execFileSync(path.join(dirs.bin, 'codex'), args, { env: launchEnv, cwd: dirs.work, stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, ...options }).toString();
  // The sandbox's own private tmux server (scripts/fixtures/private-tmux.mjs), made on first use by start().
  let server;
  const tmuxServer = () => server ??= createPrivateTmux(path.join(root, 'tmux'), { name: 'codex', env: launchEnv });
  const box = {
    root, ...dirs, mode, binary, configFile, catalog, env, launchEnv, fake,
    folder, trust, apply, rollouts, run,
    get server() { return tmuxServer(); },
    /** A tmux command on the sandbox's own server (see start()). */
    tmux: (...args) => tmuxServer().tmux(...args),
    /** Start codex in a new session of the sandbox's own tmux server: `args` after `codex` (default `--no-daemon`, as
     * Lectern starts it; `daemon: true` drops it), in `cwd` (default the trusted `work`). The pane stays after codex
     * exits (remain-on-exit), so a startup error can still be read. Returns the pane target. */
    start({ args = [], cwd = dirs.work, name = 'codex', width = 160, height = 50, daemon: useDaemon = daemon } = {}) {
      const all = [...(useDaemon || args.includes('--no-daemon') ? [] : ['--no-daemon']), ...args];
      const command = ['exec', 'codex', ...all].map((arg, index) => index ? `'${String(arg).replaceAll("'", "'\\''")}'` : arg).join(' ');
      const tmux = tmuxServer();
      tmux.tmux('new-session', '-d', '-s', name, '-x', String(width), '-y', String(height), '-c', cwd, command);
      tmux.tmux('set-option', '-t', name, 'remain-on-exit', 'on');
      return `${name}:0.0`;
    },
    /** The pane's screen as text (`ansi`: with its styles). */
    screen: (target = 'codex:0.0', { ansi = false } = {}) => tmuxServer().tmux('capture-pane', '-p', ...(ansi ? ['-e'] : []), '-t', target),
    /** Poll the pane (every 150 ms) until `test(screen)` holds; returns that screen, or throws with the last one. */
    async waitScreen(test, { target = 'codex:0.0', timeout = 30_000, what = 'the screen' } = {}) {
      let screen = '';
      for (const end = Date.now() + timeout; ; await sleep(150)) {
        try { screen = box.screen(target); } catch (error) { screen = `(no pane: ${error.message})`; }
        if (test(screen)) return screen;
        if (Date.now() > end) throw new Error(`Timed out waiting for ${what}; the pane showed:\n${screen.replaceAll(root, '<sandbox>').trimEnd()}`);
      }
    },
    /** Type one line into the box (literally), wait until the box shows it, then press Enter (typed characters followed
     * by Enter within ~120 ms are taken as a paste, and Enter as a newline). */
    async send(text, { target = 'codex:0.0', enter = true, timeout = 10_000 } = {}) {
      tmuxServer().tmux('send-keys', '-t', target, '-l', text);
      await box.waitScreen(screen => screen.split('\n').some(line => line.startsWith(`› ${text}`)), { target, timeout, what: `"${text}" in the box` });
      await sleep(200);
      if (enter) tmuxServer().tmux('send-keys', '-t', target, 'Enter');
    },
    /** Processes that run with this sandbox's CODEX_HOME (codex, its shells and tools, a daemon), wherever started. */
    processes: () => sandboxProcesses(dirs.codexHome),
    /** Linux: TCP connections of those processes to anywhere but loopback (a leak past the proxy); undefined elsewhere. */
    connections: () => outsideConnections(sandboxProcesses(dirs.codexHome)),
    /** Stop everything of the sandbox, by PID only: its own tmux server and what its panes started, a background
     * daemon (`codex app-server daemon stop`, then its updater by pid file), and any process still running with this
     * CODEX_HOME (e.g. a Backend's codex in another private tmux server: stop that server first, stopCodexServer).
     * Waits up to `timeout` ms, then SIGTERM, SIGKILL. Returns the PIDs that had to be signalled. */
    async stop({ timeout = 10_000 } = {}) {
      // The daemon starts as a child of the TUI: stop it before waiting for what the panes started.
      const tracked = server ? killServer(server) : [];
      await stopDaemon(box, timeout);
      return reap(() => [...new Set([...tracked.filter(alive), ...sandboxProcesses(dirs.codexHome)])], timeout);
    },
    /** stop(), then delete the sandbox: Codex writes its state (SQLite, session_index.jsonl) as it quits, and a
     * directory removed before that comes back. Returns stop()'s PIDs. */
    async remove(options) {
      const left = await box.stop(options);
      server?.cleanup();
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      return left;
    },
  };
  return box;
}

/** A test's idle check (not Lectern's screen reader): the input box (`› `) with its footer hint and no busy row. */
export const codexIdle = screen => /^› /m.test(screen) && /\? for shortcuts/.test(screen) && !/esc to interrupt/.test(screen);

function listFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? listFiles(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
}
/** The records of a JSONL file (a half-written last line is skipped). */
export const readJsonl = file => readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });

const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; } };
/** Every process below `pid` (one snapshot of ps). */
export function descendants(pid) {
  let table = [];
  try { table = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { maxBuffer: 16 << 20 }).toString().trim().split('\n').map(line => line.trim().split(/\s+/).map(Number)); }
  catch { return []; }
  const found = new Set([pid]);
  for (let grew = true; grew;) { grew = false; for (const [child, parent] of table) if (found.has(parent) && !found.has(child)) { found.add(child); grew = true; } }
  found.delete(pid);
  return [...found];
}
/** Wait until the processes `list()` names have exited (at most `timeout` ms), then SIGTERM and SIGKILL the rest.
 * Returns the PIDs that had to be signalled. */
async function reap(list, timeout) {
  const end = Date.now() + timeout;
  let left = list();
  while (left.length && Date.now() < end) { await sleep(100); left = left.filter(alive); }
  const signalled = [...left];
  // Say what outlived the wait (a test asserts none did; its pids alone say nothing in a CI log).
  for (const pid of signalled) {
    let what = '?';
    try { what = execFileSync('ps', ['-o', 'ppid=,pgid=,etime=,args=', '-p', String(pid)]).toString().trim().slice(0, 300); } catch { /* gone */ }
    console.error(`[codex sandbox] still running after ${timeout} ms, signalled: ${pid} ${what}`);
  }
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    left = left.filter(alive);
    for (const pid of left) { try { process.kill(pid, signal); } catch { /* exited */ } }
    if (left.length) await sleep(500);
  }
  return signalled;
}

/** Processes running with CODEX_HOME = `codexHome` (Linux: /proc/<pid>/environ; macOS: `ps -E`), other than this
 * process, its ancestors and tmux servers (a test stops those through their sockets). The CODEX_HOME is a fresh
 * mkdtemp directory, so these are the sandbox's own. */
export function sandboxProcesses(codexHome) {
  const needle = `CODEX_HOME=${codexHome}`;
  const spared = new Set([process.pid]);
  try {
    const parents = new Map(execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { maxBuffer: 16 << 20 }).toString().trim().split('\n').map(line => line.trim().split(/\s+/).map(Number)));
    for (let pid = process.ppid; pid > 1 && !spared.has(pid); pid = parents.get(pid) ?? 0) spared.add(pid);
  } catch { /* ps failed: spare this process only */ }
  const found = [];
  if (process.platform === 'linux') {
    for (const name of readdirSync('/proc')) {
      const pid = Number(name);
      if (!Number.isSafeInteger(pid) || spared.has(pid)) continue;
      try {
        if (!readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').includes(needle)) continue;
        if (/^tmux\b/.test(readFileSync(`/proc/${pid}/comm`, 'utf8'))) continue;
        found.push(pid);
      } catch { /* gone, or not ours */ }
    }
    return found;
  }
  try {
    for (const line of execFileSync('ps', ['-wwEax', '-o', 'pid=,command='], { maxBuffer: 64 << 20 }).toString().split('\n')) {
      const match = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (!match || spared.has(Number(match[1])) || /^tmux\b/.test(match[2])) continue;
      if (` ${match[2]} `.includes(` ${needle} `)) found.push(Number(match[1]));
    }
  } catch { /* no ps -E */ }
  return found;
}

const hexPort = value => parseInt(value, 16);
/** An address of /proc/net/tcp{,6} ("0100007F:1F90"; IPv6 as four little-endian words) as text. */
function procAddress(hex) {
  const [address, port] = hex.split(':');
  if (address.length === 8) return { ip: Buffer.from(address, 'hex').reverse().join('.'), port: hexPort(port) };
  const words = address.match(/.{8}/g).map(word => Buffer.from(word, 'hex').reverse());
  const bytes = Buffer.concat(words);
  const ip = bytes.subarray(0, 12).equals(Buffer.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff])) ? [...bytes.subarray(12)].join('.')
    : [...Array(8).keys()].map(i => bytes.readUInt16BE(i * 2).toString(16)).join(':').replace(/(^|:)0(:0)+(:|$)/, '::');
  return { ip, port: hexPort(port) };
}
const local = ip => /^127\./.test(ip) || ip === '0.0.0.0' || ip === '::1' || ip === '::' || ip === '0:0:0:0:0:0:0:1';
/** Linux: the TCP connections of `pids` whose far end is not loopback (anything that got past the proxy), as
 * `{ pid, remote, state }`; listening sockets are left out. undefined elsewhere. */
export function outsideConnections(pids) {
  if (process.platform !== 'linux') return undefined;
  const owners = new Map();
  for (const pid of pids) {
    let fds = [];
    try { fds = readdirSync(`/proc/${pid}/fd`); } catch { continue; }
    for (const fd of fds) {
      try { const inode = /^socket:\[(\d+)\]$/.exec(readlinkSync(`/proc/${pid}/fd/${fd}`))?.[1]; if (inode) owners.set(inode, pid); } catch { /* closed */ }
    }
  }
  const found = [];
  for (const table of new Set(pids.flatMap(pid => [`/proc/${pid}/net/tcp`, `/proc/${pid}/net/tcp6`]))) {
    let lines = [];
    try { lines = readFileSync(table, 'utf8').trim().split('\n').slice(1); } catch { continue; }
    for (const line of lines) {
      const [, , remote, state, , , , , , inode] = line.trim().split(/\s+/);
      if (!owners.has(inode) || state === '0A') continue;
      const far = procAddress(remote);
      if (!local(far.ip)) found.push({ pid: owners.get(inode), remote: `${far.ip}:${far.port}`, state });
    }
  }
  return found;
}

/** Stop a private tmux server (scripts/fixtures/private-tmux.mjs) whose panes ran codex, and every process those panes
 * started, by PID: kill the server, wait up to `timeout` ms, then SIGTERM, SIGKILL. Returns the PIDs signalled. */
export async function stopCodexServer(server, { timeout = 10_000 } = {}) {
  const tracked = killServer(server);
  return reap(() => tracked.filter(alive), timeout);
}
/** Kill a private tmux server; returns the PIDs its panes ran (and their descendants) to wait for. */
function killServer(server) {
  let panes = [];
  try { panes = server.tmux('list-panes', '-a', '-F', '#{pane_pid}').split('\n').map(Number).filter(pid => Number.isSafeInteger(pid) && pid > 1); }
  catch { /* no server running */ }
  const tracked = [...new Set(panes.flatMap(pid => [pid, ...descendants(pid)]))];
  server.kill();
  return tracked;
}

/** The sandbox's background app-server (daemon_auto_start, or a TUI started without --no-daemon) outlives the pane:
 * ask it to stop (`codex app-server daemon stop`), then stop its updater (`app-server daemon pid-update-loop`, which
 * `daemon stop` leaves running) by its pid file, if that process still runs with this CODEX_HOME. Its control socket
 * is CODEX_HOME/app-server-control/app-server-control.sock, a link into the machine-wide /tmp/codex-daemon-<uid>/
 * (uds/src/daemon_directory.rs): the link's own target goes too, nothing else there. */
async function stopDaemon(box, timeout) {
  const state = path.join(box.codexHome, 'app-server-daemon');
  const socket = path.join(box.codexHome, 'app-server-control', 'app-server-control.sock');
  const target = (() => { try { return lstatSync(socket).isSymbolicLink() ? path.resolve(path.dirname(socket), readlinkSync(socket)) : undefined; } catch { return undefined; } })();
  if (!existsSync(state) && !target) return;
  try { box.run(['app-server', 'daemon', 'stop'], { timeout: 15_000 }); } catch { /* not running */ }
  const ours = new Set(sandboxProcesses(box.codexHome));
  for (const name of ['daemon.pid', 'daemon-updater.pid', 'app-server.pid', 'app-server-updater.pid']) {
    let pid;
    try { pid = JSON.parse(readFileSync(path.join(state, name), 'utf8')).pid; } catch { continue; }
    if (Number.isSafeInteger(pid) && ours.has(pid)) { try { process.kill(pid, 'SIGTERM'); } catch { /* exited */ } }
  }
  for (const end = Date.now() + timeout; [...ours].some(alive) && Date.now() < end;) await sleep(100);
  const shared = (() => { try { return path.join(realpathSync('/tmp'), `codex-daemon-${process.getuid?.() ?? 0}`); } catch { return undefined; } })();
  if (target && shared && path.dirname(target) === shared) {
    try { if (lstatSync(target).isSocket()) rmSync(target, { force: true }); } catch { /* already gone */ }
  }
}
