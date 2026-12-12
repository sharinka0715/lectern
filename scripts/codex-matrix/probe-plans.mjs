// Run example plans (plans.mjs) against a real Codex in the sandbox, one message each, and print what came back: the
// end of the screen, the fake's requests (kind, plan, step, tools), refused outside hosts, connections past the proxy.
// Usage: node scripts/codex-matrix/probe-plans.mjs [provider|chatgpt] [--model gpt-fake-code] [--quota both|weekly|none]
//          [--extra '<toml>'] [--feature <name>] [--keep] [plan | /command ...]   (no plan: all of them)
import { DEMO_PLANS } from './plans.mjs';
import { QUOTAS, startFakeCodex } from './fake-codex.mjs';
import { codexSandbox, findCodex } from './sandbox.mjs';

const t0 = Date.now();
const say = (...args) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s]`, ...args);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const argv = process.argv.slice(2);
const option = name => { const at = argv.indexOf(name); return at < 0 ? undefined : argv.splice(at, 2)[1]; };
const flag = name => { const at = argv.indexOf(name); return at >= 0 && !!argv.splice(at, 1); };
const model = option('--model'), quota = option('--quota'), extra = option('--extra') ?? '', keep = flag('--keep');
// --feature name (repeatable): turn on a [features] entry, e.g. default_mode_request_user_input.
const features = {};
for (let name; (name = option('--feature'));) features[name] = true;
const mode = ['provider', 'chatgpt'].includes(argv[0]) ? argv.shift() : 'provider';
const names = argv.length ? argv : Object.keys(DEMO_PLANS).filter(name => name !== 'child' && name !== 'held');
if (!findCodex()) { console.log('codex is not installed'); process.exit(0); }

const idle = screen => /^› /m.test(screen) && !/esc to interrupt/.test(screen);
const fake = await startFakeCodex({ plans: DEMO_PLANS, tls: mode === 'chatgpt', ...(quota && { quota: QUOTAS[quota] }) });
const box = codexSandbox({ fake, mode, model, extra, features });
const leaks = [];
const watch = setInterval(() => { for (const found of box.connections() ?? []) leaks.push(found); }, 250);
try {
  const target = box.start();
  const until = async (test, timeout = 30_000) => {
    for (const end = Date.now() + timeout; Date.now() < end; await sleep(200)) { const screen = box.screen(target); if (test(screen)) return screen; }
    return undefined;
  };
  if (!await until(screen => idle(screen) && /\? for shortcuts|context left|Context/.test(screen))) throw new Error(`no input box:\n${box.screen(target)}`);
  say(`codex ${mode} started (${model ?? 'default model'})`);
  for (const name of names) {
    const from = fake.requests.length;
    // A name starting with / is sent as it is (a command, e.g. /compact).
    box.tmux('send-keys', '-t', target, '-l', name.startsWith('/') ? `${name} ` : `run ${name} cx:${name}`);
    await sleep(300);
    box.tmux('send-keys', '-t', target, 'Enter');
    await sleep(1500);
    const screen = await until(idle, 30_000) ?? box.screen(target);
    say(`--- ${name}: ${fake.requests.slice(from).map(entry => `${entry.kind}${entry.remote ? '(remote)' : ''}:${entry.plan ?? '-'}#${entry.step}`).join(' ')}`);
    console.log(screen.replaceAll(box.root, '<sandbox>').trimEnd().split('\n').filter(line => line.trim()).slice(-16).map(line => `    | ${line}`).join('\n'));
    if (/Would you like to|Press enter to confirm/.test(screen)) { box.tmux('send-keys', '-t', target, 'Escape'); await sleep(800); }
  }
  const first = fake.requests.find(entry => entry.kind === 'main');
  say('tools offered:', JSON.stringify(first?.tools));
  say('encoding:', first?.encoding ?? 'none', '· websocket attempts:', fake.others.filter(entry => entry.websocket).length);
  say('refused outside hosts:', JSON.stringify([...new Set(fake.external.map(entry => entry.target))]));
  say('unknown paths:', JSON.stringify([...new Set(fake.unknown.map(entry => `${entry.method} ${entry.path}`))]));
  say('connections past the proxy:', JSON.stringify(leaks));
} finally {
  clearInterval(watch);
  if (keep) say('kept', box.root, 'socket', box.server.socket);
  else say('signalled:', JSON.stringify(await box.remove()));
  await fake.close();
}
