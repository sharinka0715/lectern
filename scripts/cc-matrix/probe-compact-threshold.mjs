// node scripts/cc-matrix/probe-compact-threshold.mjs [--versions a,b] [--window 100000]
// Where Claude Code compacts on its own: an auto-compact window set with --settings, a reply that reports N input
// tokens, then the next prompt; a compact_boundary record before its reply means N reached the threshold. N is
// bisected. Static reading of 2.1.334/2.1.337 gives window − min(max output, 20,000) − 13,000.
import crypto from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureVersion } from './install.mjs';
import { resolveVersions } from './versions.mjs';
import { startFakeApi } from './fake-api.mjs';
import { createSandbox } from './sandbox.mjs';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const window = Number(option('--window') ?? 100000);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const { versions } = await resolveVersions({ list: option('--versions') });
const settings = JSON.stringify({ promptSuggestionEnabled: false, autoCompactWindow: window });
const started = Date.now();
const log = line => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${line}`);
async function records(config) {
  const projects = path.join(config, 'projects');
  for (const dir of await readdir(projects).catch(() => []))
    for (const name of await readdir(path.join(projects, dir)))
      if (name.endsWith('.jsonl')) return (await readFile(path.join(projects, dir, name), 'utf8')).split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return {}; } });
  return [];
}
for (const version of versions) {
  const binary = await ensureVersion(version, { log });
  const api = await startFakeApi({});
  let current = 1000;
  api.script('p', () => ({ text: `Counted ${current} (ccm-ok).`, inputTokens: current, cacheWrite: 0, cacheRead: 0 }));
  const sandbox = await createSandbox({ version, binary, api, label: `${version}-compact` });
  try {
    const quote = arg => `'${arg.replaceAll("'", "'\\''")}'`;
    const command = 'exec ' + [path.join(sandbox.home, '.local', 'bin', 'claude'), '--settings', settings, '--session-id', crypto.randomUUID()].map(quote).join(' ');
    sandbox.tmux('new-session', '-d', '-s', 'lectern-compact', '-x', '120', '-y', '40', '-c', sandbox.work, ...Object.entries(sandbox.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), command);
    const pane = sandbox.tmux('list-panes', '-t', 'lectern-compact', '-F', '#{pane_id}').trim();
    const keys = (...k) => sandbox.tmux('send-keys', '-t', pane, ...k);
    const screen = () => sandbox.capture(pane);
    const idle = async (ms = 60_000) => { for (const end = Date.now() + ms; Date.now() < end; await delay(200)) if (/^❯\s*$/m.test(screen()) && !/esc to interrupt/i.test(screen())) return true; return false; };
    const boundaries = async () => (await records(sandbox.env.CLAUDE_CONFIG_DIR)).filter(r => r.subtype === 'compact_boundary');
    let turn = 0;
    const send = async tokens => {
      current = tokens;
      const before = (await records(sandbox.env.CLAUDE_CONFIG_DIR)).filter(r => r.type === 'assistant').length;
      keys('-l', `turn ${++turn} ccm:p`); await delay(400); keys('Enter');
      for (const end = Date.now() + 90_000; Date.now() < end; await delay(300))
        if ((await records(sandbox.env.CLAUDE_CONFIG_DIR)).filter(r => r.type === 'assistant').length > before) break;
      await delay(800); await idle();
    };
    /** Whether a reply that reports `tokens` makes Claude Code compact before the next request. */
    const compactsAfter = async tokens => {
      await send(tokens);
      const seen = (await boundaries()).length;
      await send(1000);
      const after = await boundaries();
      const compacted = after.length > seen;
      log(`${version}: ${tokens} → ${compacted ? `compacted (trigger ${after.at(-1)?.compactMetadata?.trigger}, preTokens ${after.at(-1)?.compactMetadata?.preTokens})` : 'no'}`);
      return compacted;
    };
    await idle();
    await send(1000);
    let lo = Math.round(window * 0.4), hi = window;
    if (await compactsAfter(lo)) log(`${version}: compacts already at ${lo}`);
    else if (!await compactsAfter(hi)) log(`${version}: no compaction up to ${hi}`);
    else {
      while (hi - lo > 200) { const mid = Math.round((lo + hi) / 2 / 50) * 50; if (await compactsAfter(mid)) hi = mid; else lo = mid; }
      log(`RESULT ${version}: window ${window}, compacts after a reply of ${lo + 1}–${hi} tokens (formula ${window - 33000})`);
    }
  } finally { await sandbox.close(); await api.close(); }
}
