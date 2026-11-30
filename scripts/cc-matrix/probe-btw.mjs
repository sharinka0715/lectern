// node scripts/cc-matrix/probe-btw.mjs [--versions a,b] [--output dir]
// Samples Claude Code's /btw side question in the matrix sandbox (loopback fake API, private tmux) and
// writes each frame (capture-pane -e) to <output>/frames/<version>-<case>.txt, the source of
// tests/fixtures/btw/: typed, answering, settled; a long answer at its top, after PageDown, End, Down and
// seven Downs; wide characters; a long question; browsed back; an API error; many questions; cleared;
// while a reply runs; reopened with a bare /btw and forked. <output>/<version>.txt has the plain frames
// and the session record (sessions/<pid>.json) and transcript rows seen; <output>/<version>-requests the
// requests (CC_MATRIX_DUMP). What it found (2.1.300–2.1.332) is described in src/core/btw-screen.ts.
import crypto from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ensureVersion } from './install.mjs';
import { resolveVersions } from './versions.mjs';
import { startFakeApi } from './fake-api.mjs';
import { createSandbox } from './sandbox.mjs';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const output = path.resolve(option('--output') ?? path.join('test-results', 'cc-btw'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const { versions } = await resolveVersions({ list: option('--versions') });
const settings = JSON.stringify({ promptSuggestionEnabled: false, permissions: { defaultMode: 'auto' } });

async function jsonl(config) {
  const projects = path.join(config, 'projects');
  const out = [];
  for (const dir of await readdir(projects).catch(() => [])) for (const name of await readdir(path.join(projects, dir))) if (name.endsWith('.jsonl'))
    for (const line of (await readFile(path.join(projects, dir, name), 'utf8')).split('\n').filter(Boolean)) {
      try { const r = JSON.parse(line); out.push({ file: name.slice(0, 8), type: r.type, subtype: r.subtype, isMeta: r.isMeta, text: JSON.stringify(r.message?.content ?? r.content ?? '').slice(0, 160) }); } catch {}
    }
  return out;
}

await mkdir(output, { recursive: true });
for (const version of versions) {
  const binary = await ensureVersion(version, { log: line => console.log(line) });
  const api = await startFakeApi({});
  const dump = path.join(output, `${version}-requests`);
  await mkdir(dump, { recursive: true });
  process.env.CC_MATRIX_DUMP = dump;
  const long = Array.from({ length: 60 }, (_, i) => i % 10 === 9 ? `Paragraph end ${i + 1}.\n` : `- Item ${i + 1} of the **long** side answer`).join('\n');
  api.script('btwa', () => ({ text: '# Heading\n\nSide answer A: `code` and **bold** and *italic*.\n\n```js\nconst a = 1;\n```\n\n' + long }));
  api.script('btws', () => ({ text: 'Streaming side answer: ' + Array.from({ length: 40 }, (_, i) => `word${i}`).join(' '), delayMs: 120, chunk: 12 }));
  api.script('btwb', () => ({ text: 'Short side answer.' }));
  api.script('btwz', () => ({ text: '中文的旁问回答：' + '这是一段很长的中文内容，用来观察折行。'.repeat(12) }));
  api.script('btwerr', () => ({ status: 400 }));
  api.script('slow', () => ({ text: 'Slow answer for the main turn.', gate: 'slow' }));
  api.script('btwslow', () => ({ text: 'Answer while the main turn runs.', gate: 'btwslow' }));
  const sandbox = await createSandbox({ version, binary, api, label: `${version}-btw` });
  const frames = [];
  const fixtures = path.join(output, 'frames');
  await mkdir(fixtures, { recursive: true });
  const clean = text => text.replaceAll(sandbox.root, '/tmp/ccm-sandbox');
  const raw = async (pane, label) => {
    const plain = sandbox.capture(pane), styled = sandbox.tmux('capture-pane', '-p', '-e', '-t', pane);
    frames.push(`===== ${label}\n${plain}`);
    await writeFile(path.join(fixtures, `${version}-${label}.txt`), clean(styled));
  };
  const note = (label, value) => frames.push(`>>>>> ${label} ${typeof value === 'string' ? value : JSON.stringify(value)}`);
  const presence = async pid => { try { const r = JSON.parse(await readFile(path.join(sandbox.env.CLAUDE_CONFIG_DIR, 'sessions', `${pid}.json`), 'utf8')); return { status: r.status, waitingFor: r.waitingFor }; } catch { return {}; } };
  try {
    const quote = arg => `'${arg.replaceAll("'", "'\\''")}'`;
    const command = 'exec ' + [path.join(sandbox.home, '.local', 'bin', 'claude'), '--settings', settings, '--session-id', crypto.randomUUID()].map(quote).join(' ');
    sandbox.tmux('new-session', '-d', '-s', 'lectern-btw', '-x', '120', '-y', '40', '-c', sandbox.work, ...Object.entries(sandbox.env).flatMap(([k, v]) => ['-e', `${k}=${v}`]), command);
    const pane = sandbox.tmux('list-panes', '-t', 'lectern-btw', '-F', '#{pane_id}').trim();
    const pid = sandbox.tmux('display-message', '-p', '-t', pane, '#{pane_pid}').trim();
    const keys = (...k) => sandbox.tmux('send-keys', '-t', pane, ...k);
    const idle = async () => { for (const end = Date.now() + 20_000; Date.now() < end && !/^❯\s*$/m.test(sandbox.capture(pane));) await delay(100); };
    const settled = async () => { for (const end = Date.now() + 20_000; Date.now() < end && /Answering…/.test(sandbox.capture(pane));) await delay(100); await delay(300); };
    const ask = async q => { keys('-l', `/btw ${q}`); await delay(400); keys('Enter'); };
    const close = async () => { keys('Escape'); await delay(500); await idle(); };
    await idle();
    keys('-l', 'Hello there ccm:hello'); await delay(300); keys('Enter');
    for (const end = Date.now() + 20_000; Date.now() < end && !/OK\./.test(sandbox.capture(pane));) await delay(100);
    await delay(800); await idle();
    keys('-l', '/btw stream please ccm:btws'); await delay(600); await raw(pane, 'typed-question'); keys('Enter'); await delay(700); await raw(pane, 'answering');
    await settled(); await raw(pane, 'settled'); await close();
    await ask('long please ccm:btwa'); await settled(); await raw(pane, 'long-top');
    keys('PageDown'); await delay(300); await raw(pane, 'long-pagedown');
    keys('End'); await delay(300); await raw(pane, 'long-end');
    keys('Home'); await delay(300); keys('Down'); await delay(300); await raw(pane, 'long-down');
    keys('Down', 'Down', 'Down', 'Down', 'Down', 'Down'); await delay(300); await raw(pane, 'long-down7');
    await close();
    await ask('中文问题 ccm:btwz'); await settled(); await raw(pane, 'cjk'); await close();
    await ask('a long question that wraps ' + Array.from({ length: 30 }, (_, i) => `part${i}`).join(' ') + ' ccm:btwb'); await settled(); await raw(pane, 'long-question');
    keys('S-Left'); await delay(400); await raw(pane, 'browse'); await close();
    await ask('fail please ccm:btwerr'); await delay(4000); await settled(); await raw(pane, 'error'); await close();
    for (let i = 0; i < 5; i++) { await ask(`question number ${i} ccm:btwb`); await settled(); await close(); }
    await ask('the last of many ccm:btwb'); await settled(); await raw(pane, 'many');
    keys('x'); await delay(800); await raw(pane, 'cleared'); await close();
    keys('-l', 'Work slowly ccm:slow'); await delay(300); keys('Enter'); await delay(1500);
    await ask('while busy ccm:btwslow'); await delay(800); await raw(pane, 'busy-answering'); note('presence busy-answering', await presence(pid));
    api.release('btwslow'); await settled(); await raw(pane, 'busy-settled'); note('presence busy-settled', await presence(pid));
    keys('Escape'); await delay(600); await raw(pane, 'busy-closed'); api.release('slow'); await delay(1500); await idle();
    note('presence idle', await presence(pid));
    keys('-l', '/btw'); await delay(600); await raw(pane, 'typed-bare'); keys('Enter'); await delay(800); await raw(pane, 'reopened'); note('presence reopened', await presence(pid));
    keys('f'); await delay(2500); await raw(pane, 'forked');
    note('jsonl', (await jsonl(sandbox.env.CLAUDE_CONFIG_DIR)).filter(r => r.type === 'user' || r.type === 'system' && r.subtype !== 'turn_duration'));
  } finally {
    await writeFile(path.join(output, `${version}.txt`), frames.join('\n').replaceAll(sandbox.root, '/tmp/ccm-sandbox'));
    await sandbox.close(); await api.close();
  }
  console.log(`${version}: ${frames.length} frames → ${output}`);
}
