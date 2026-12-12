// An isolated HOME for a real agy against the fake gateway: agy's onboarding is marked done
// (cache/onboarding.json), every other host goes to a closed proxy port, auto-update is off.
// Nothing here reads or writes the real ~/.gemini.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

/** The agy to test: AGY_BIN, else agy on PATH, else ~/.local/bin/agy (where the installer puts it). */
export function findAgy(env = process.env) {
  if (env.AGY_BIN && existsSync(env.AGY_BIN)) return env.AGY_BIN;
  try { return execFileSync('sh', ['-c', 'command -v agy'], { env }).toString().trim() || undefined; } catch { /* not on PATH */ }
  const local = join(homedir(), '.local', 'bin', 'agy');
  return existsSync(local) ? local : undefined;
}

/** A certificate authority and a certificate for aiplatform.googleapis.com (and businessaicode.googleapis.com, which
 * agy 1.5.30 asks for its model catalog first) signed by it (openssl), so the fake gateway can stand in for Vertex AI
 * behind agy's HTTPS proxy: `{ key, cert }` for startGateway's `tls`, `ca` for the sandbox (AGY_CA_CERT). */
export function vertexCertificates(dir = mkdtempSync(join(tmpdir(), 'lectern-agy-ca-'))) {
  mkdirSync(dir, { recursive: true });
  const file = name => join(dir, name);
  const openssl = (...args) => execFileSync('openssl', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  writeFileSync(file('ca.ext'), 'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n');
  writeFileSync(file('server.ext'), 'basicConstraints=CA:FALSE\nsubjectAltName=DNS:aiplatform.googleapis.com,DNS:businessaicode.googleapis.com\nextendedKeyUsage=serverAuth\n');
  openssl('genrsa', '-out', file('ca.key'), '2048');
  openssl('req', '-new', '-key', file('ca.key'), '-subj', '/CN=Lectern test CA', '-out', file('ca.csr'));
  openssl('x509', '-req', '-in', file('ca.csr'), '-signkey', file('ca.key'), '-days', '2', '-extfile', file('ca.ext'), '-out', file('ca.pem'));
  openssl('genrsa', '-out', file('server.key'), '2048');
  openssl('req', '-new', '-key', file('server.key'), '-subj', '/CN=aiplatform.googleapis.com', '-out', file('server.csr'));
  openssl('x509', '-req', '-in', file('server.csr'), '-CA', file('ca.pem'), '-CAkey', file('ca.key'), '-CAcreateserial', '-days', '2',
    '-extfile', file('server.ext'), '-out', file('server.pem'));
  return { ca: file('ca.pem'), key: readFileSync(file('server.key')), cert: readFileSync(file('server.pem')) };
}

/** `adc`: sign in with Application Default Credentials (a service account whose token endpoint is the fake gateway)
 * instead of the enterprise gateway: agy then offers its own model list with reasoning efforts (/effort, the effort
 * gauge in /model) as a Google account does, and asks Vertex AI through the gateway acting as proxy. `adc.ca` is
 * vertexCertificates().ca, the gateway started with its `tls`. */
export function agySandbox({ gatewayPort, root: given = mkdtempSync(join(tmpdir(), 'lectern-agy-')), adc }) {
  // agy trusts folders by their physical path (macOS: /var/folders is /private/var/folders).
  const root = realpathSync(given);
  const home = join(root, 'home');
  const state = join(home, '.gemini', 'antigravity-cli');
  mkdirSync(join(state, 'cache'), { recursive: true });
  writeFileSync(join(state, 'cache', 'onboarding.json'), JSON.stringify({ consumerOnboardingComplete: false, enterpriseOnboardingComplete: true, onboardingComplete: false }));
  const folder = (name, trusted = true) => {
    const path = join(root, name);
    mkdirSync(path, { recursive: true });
    return { path, trusted };
  };
  const trust = paths => writeFileSync(join(state, 'settings.json'), JSON.stringify({ trustedWorkspaces: paths }, null, 2));
  const gateway = `http://127.0.0.1:${gatewayPort}`;
  // ADC: every other Google host goes to the gateway, which refuses all but Vertex AI.
  const proxy = adc ? gateway : 'http://127.0.0.1:9';
  const account = adc && join(root, 'service-account.json');
  if (account) {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    writeFileSync(account, JSON.stringify({ type: 'service_account', project_id: 'fake-project', private_key_id: 'fake', private_key: privateKey,
      client_email: 'fake@service-account.example.com', client_id: '1', token_uri: `${gateway}/token` }));
  }
  const env = {
    HOME: home,
    ...(adc ? { AGY_ADC_AUTH: '1', GOOGLE_APPLICATION_CREDENTIALS: account, GOOGLE_CLOUD_PROJECT: 'fake-project', CLOUD_CODE_URL: gateway, AGY_CA_CERT: adc.ca }
      : { AGY_LLM_GATEWAY_URL: gateway, AGY_LLM_GATEWAY_API_KEY: 'fake-key' }),
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    HTTPS_PROXY: proxy, HTTP_PROXY: proxy, https_proxy: proxy, http_proxy: proxy,
    NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
  };
  // Once agy has exited (stopAgyServer): it writes its caches as it quits, and would bring a removed home back.
  const remove = () => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  return { root, home, state, env, folder, trust, remove };
}

/** agy 1.5.29 starts in its auto mode, which runs commands without asking (in a sandbox of its own, which some
 * containers cannot start). A test of the permission cards switches the pane `target` to agy's default mode, which
 * asks before each tool: Shift+Tab goes auto → plan → default → accept-edits (1.5.30, through a gateway or signed in
 * with ADC: it starts in the default mode, then accept-edits → plan → default). agy has no flag or setting for it and
 * does not keep it. The empty box names the mode ("Plan mode: … (shift+tab to cycle)", none in the default mode) only
 * after a switch (agy drops it once a message has gone): round to plan mode, then once more. `tmux`: the server's
 * command runner (private-tmux.mjs). */
export async function askBeforeTools(tmux, target) {
  const hint = () => /^> (Auto|Plan|Accept-edits) mode: .*\(shift\+tab to cycle\)$/m.exec(tmux('capture-pane', '-p', '-t', target).trimEnd().split('\n').slice(-8).join('\n'))?.[1];
  const press = async () => { tmux('send-keys', '-t', target, 'BTab'); await new Promise(resolve => setTimeout(resolve, 700)); };
  for (let i = 0; i < 4 && hint() !== 'Plan'; i++) await press();
  if (hint() !== 'Plan') throw new Error(`agy in ${target} did not show its plan mode`);
  await press();
  if (hint()) throw new Error(`agy in ${target} is in its ${hint()} mode, not the default one`);
}

/** Stop a private tmux server (scripts/fixtures/private-tmux.mjs) whose panes ran agy, and wait until those agy
 * processes have exited, at most `timeout` ms: agy writes its caches as it quits, and a sandbox removed before that
 * comes back as a stray home/.gemini. */
export async function stopAgyServer(server, timeout = 15_000) {
  let pids = [];
  try { pids = server.tmux('list-panes', '-a', '-F', '#{pane_pid}').split('\n').map(Number).filter(pid => Number.isSafeInteger(pid) && pid > 1); }
  catch { /* no server running */ }
  server.kill();
  const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; } };
  for (const end = Date.now() + timeout; pids.some(alive) && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 50));
}
