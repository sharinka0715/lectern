// An isolated HOME for a real agy against the fake gateway: agy's onboarding is marked done
// (cache/onboarding.json), every other host goes to a closed proxy port, auto-update is off.
// Nothing here reads or writes the real ~/.gemini.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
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

export function agySandbox({ gatewayPort, root: given = mkdtempSync(join(tmpdir(), 'lectern-agy-')) }) {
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
  const env = {
    HOME: home,
    AGY_LLM_GATEWAY_URL: `http://127.0.0.1:${gatewayPort}`,
    AGY_LLM_GATEWAY_API_KEY: 'fake-key',
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', http_proxy: 'http://127.0.0.1:9',
    NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
  };
  return { root, home, state, env, folder, trust };
}
