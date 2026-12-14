// Blocking questions only (codex/blocking-questions.ts): the catalog filter on catalogs as Codex writes them (compact,
// pretty, the built-in one), and the pane's shell staging the copy with a stand-in codex (sources, fallbacks, the
// profile's keys, the sweep, the watcher removing the copy).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CODEX_ASYNC_QUESTION_TOOLS, CODEX_CATALOG_FILTER_AWK, CODEX_DEFAULT_MODE_QUESTIONS, CODEX_TOOL_OFF, codexCatalogPrelude } from '../src/codex/blocking-questions';
import { CODEX_NO_TIPS, CODEX_STATUS_LINE, codexLaunchArgs } from '../src/codex/backend';
import { quoteShell as q } from '../src/backend/transport';
import { codexBinary } from './helpers/codex-sandbox';

/** These run their command in /bin/sh with awk (the target's shell): Windows has neither as the target does. */
const posix = process.platform === 'win32' && 'POSIX sh and awk';

const filter = (text: string) => execFileSync('awk', ['-v', `tools=${CODEX_ASYNC_QUESTION_TOOLS.join(',')}`, '-v', `prefix=${CODEX_TOOL_OFF}`, CODEX_CATALOG_FILTER_AWK],
  { input: text, env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 64 << 20 }).toString();
const model = (slug: string, tools: string[]) => ({ slug, display_name: slug.toUpperCase(), experimental_supported_tools: tools,
  base_instructions: 'Use `functions.request_user_input_async` to ask. A JSON hint: "request_user_input_async" and \\"send_user_message_async\\".',
  model_messages: { tools: { send_user_message_async: { description: 'asks' } }, instructions_template: 'experimental_supported_tools: "request_user_input_async"' },
  supported_reasoning_levels: [{ effort: 'low', description: 'Fast' }] });
const CATALOG = { models: [model('a', ['request_user_input_async', 'send_message_to_user_async', 'clock']), model('b', ['send_user_message_async', 'clock']), model('c', [])] };
const expected = () => {
  const copy = structuredClone(CATALOG);
  for (const row of copy.models) row.experimental_supported_tools = row.experimental_supported_tools.map(tool =>
    (CODEX_ASYNC_QUESTION_TOOLS as readonly string[]).includes(tool) ? CODEX_TOOL_OFF + tool : tool);
  return copy;
};

test('the catalog filter renames the non-blocking question tools in experimental_supported_tools only', { skip: posix }, () => {
  // Compact (codex debug models), pretty (models_cache.json is written by serde's pretty printer), CRLF.
  for (const text of [JSON.stringify(CATALOG), JSON.stringify(CATALOG, null, 2), JSON.stringify(CATALOG, null, 2).replaceAll('\n', '\r\n')]) {
    assert.deepEqual(JSON.parse(filter(text)), expected());
  }
  // A catalog that names neither, and lines with no catalog at all, are left byte for byte.
  const plain = JSON.stringify({ models: [model('c', ['clock'])] }, null, 2) + '\n';
  assert.equal(filter(plain), plain);
  // The array's name as a value, not a key: no array follows.
  const value = JSON.stringify({ models: [{ slug: 'x', note: 'experimental_supported_tools', list: ['request_user_input_async'] }] });
  assert.deepEqual(JSON.parse(filter(value)), JSON.parse(value));
});

test('the built-in catalog keeps everything but the two entries', { skip: !codexBinary && 'codex is not installed' }, () => {
  const text = execFileSync(codexBinary!, ['debug', 'models', '--bundled'], { maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  const before = JSON.parse(text) as { models: { slug: string; experimental_supported_tools?: string[] }[] };
  const after = JSON.parse(filter(text)) as typeof before;
  assert.ok(before.models.some(row => row.experimental_supported_tools?.includes('request_user_input_async')), 'the catalog offers it to some model');
  for (const row of after.models) for (const tool of CODEX_ASYNC_QUESTION_TOOLS) assert.ok(!row.experimental_supported_tools?.includes(tool), `${row.slug} ${tool}`);
  const renamed = (rows: typeof before.models) => rows.map(row => ({ ...row, experimental_supported_tools: row.experimental_supported_tools?.map(tool => tool.replace(CODEX_TOOL_OFF, '')) }));
  assert.deepEqual(renamed(after.models), before.models);
});

test('blocking launches ask for Default-mode questions', { skip: posix }, () => {
  assert.deepEqual(codexLaunchArgs(), ['--no-daemon', '-c', CODEX_STATUS_LINE, '-c', CODEX_NO_TIPS]);
  assert.deepEqual(codexLaunchArgs(true), ['--no-daemon', '-c', CODEX_STATUS_LINE, '-c', CODEX_NO_TIPS, '-c', CODEX_DEFAULT_MODE_QUESTIONS]);
  assert.equal(CODEX_DEFAULT_MODE_QUESTIONS, 'features.default_mode_request_user_input=true');
});

/** The pane's shell up to `exec codex`, with a stand-in codex that logs its arguments and prints `DEBUG` for
 * `debug models`, `BUNDLED` for `--bundled` (each failing when unset); prints the arguments set, then the copy. */
function stage(root: string, env: Record<string, string>, profileFile?: string) {
  const bin = path.join(root, 'bin', 'codex');
  if (!existsSync(bin)) {
    mkdirSync(path.dirname(bin), { recursive: true });
    writeFileSync(bin, `#!/bin/sh
printf '%s\\n' "$*" >> "$LOG"
case "$*" in
  ('login status') printf '%s\n' "\${LOGIN:-Not logged in}" ;;
  (*'debug models --bundled'*) [ -n "$BUNDLED" ] || exit 1; cat "$BUNDLED" ;;
  (*'debug models'*) [ -n "$DEBUG" ] || exit 1; cat "$DEBUG" ;;
esac
`);
    chmodSync(bin, 0o755);
  }
  const script = `${codexCatalogPrelude({ command: bin, ...(profileFile && { profileFile: q(profileFile) }) })}printf '%s\\n' "$@"; if [ $# = 2 ]; then cat "\${2#model_catalog_json=}"; fi`;
  const log = path.join(root, 'log');
  rmSync(log, { force: true });
  const run = spawnSync('sh', ['-c', script], { env: { PATH: process.env.PATH!, HOME: root, TMPDIR: path.join(root, 'tmp'), LOG: log, ...env }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const [flag = '', value = '', ...rest] = run.stdout.split('\n');
  return { flag, value, copy: rest.join('\n'), calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [] };
}
const privateDir = (root: string) => path.join(root, 'tmp', `lectern-settings-${process.getuid!()}`);
async function gone(file: string) {
  for (let i = 0; i < 40 && existsSync(file); i++) await new Promise(resolve => setTimeout(resolve, 250));
  return !existsSync(file);
}

test('the pane stages the catalog codex debug models gives, renamed, and its watcher removes it after Codex', { skip: process.platform === 'win32' && 'POSIX sh', timeout: 60_000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'lectern-cx-catalog-'));
  try {
    mkdirSync(path.join(root, 'tmp'));
    const catalog = path.join(root, 'catalog.json'), bundled = path.join(root, 'bundled.json');
    writeFileSync(catalog, JSON.stringify(CATALOG));
    writeFileSync(bundled, JSON.stringify({ models: [model('builtin', ['request_user_input_async'])] }));
    // A copy whose Codex is gone is swept; a live one stays.
    const dead = spawnSync('true').pid!, dir = privateDir(root);
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(path.join(dir, `codex-catalog-${dead}.json`), '{}');
    writeFileSync(path.join(dir, `codex-catalog-${process.pid}.json`), '{}');
    // codex debug models answers.
    let staged = stage(root, { DEBUG: catalog, BUNDLED: bundled });
    assert.equal(staged.flag, '-c');
    const file = staged.value.replace(/^model_catalog_json=/u, '');
    assert.match(file, new RegExp(`^${dir}/codex-catalog-\\d+\\.json$`, 'u'));
    assert.deepEqual(JSON.parse(staged.copy), expected());
    assert.deepEqual(staged.calls, ['login status', 'debug models']);
    assert.equal((await import('node:fs')).statSync(dir).mode & 0o777, 0o700);
    assert.ok(!existsSync(path.join(dir, `codex-catalog-${dead}.json`)), 'swept');
    assert.ok(existsSync(path.join(dir, `codex-catalog-${process.pid}.json`)), 'kept');
    assert.ok(await gone(file), 'the watcher removed the copy once the shell (Codex) was gone');
    // It fails: the built-in catalog.
    staged = stage(root, { BUNDLED: bundled });
    assert.deepEqual(staged.calls, ['login status', 'debug models', 'debug models --bundled']);
    assert.deepEqual(JSON.parse(staged.copy).models[0].experimental_supported_tools, [`${CODEX_TOOL_OFF}request_user_input_async`]);
    // Nothing: Codex as it is, and no temporary file left.
    staged = stage(root, {});
    assert.deepEqual([staged.flag, staged.value], ['', '']);
    assert.deepEqual(readdirSync(dir).filter(name => name.startsWith('.catalog')), []);
    // A ChatGPT sign-in: the account's catalog as Codex cached it (Codex 0.177.4's debug models gives the built-in one
    // there); without a cache, debug models.
    mkdirSync(path.join(root, '.codex'), { recursive: true });
    writeFileSync(path.join(root, '.codex', 'models_cache.json'), JSON.stringify({ fetched_at: 'x', etag: 'y', ...CATALOG }, null, 2));
    staged = stage(root, { DEBUG: bundled, LOGIN: 'Logged in using ChatGPT' });
    assert.deepEqual(staged.calls, ['login status']);
    assert.deepEqual(JSON.parse(staged.copy).models, expected().models);
    staged = stage(root, { DEBUG: catalog, LOGIN: 'API key configured - sk-…' });
    assert.deepEqual(staged.calls, ['login status', 'debug models'], 'an API key: the catalog it may use, not the account cache');
    rmSync(path.join(root, '.codex'), { recursive: true });
    staged = stage(root, { DEBUG: catalog, LOGIN: 'Logged in using ChatGPT' });
    assert.deepEqual(staged.calls, ['login status', 'debug models']);
    assert.deepEqual(JSON.parse(staged.copy), expected());
    // A profile naming a catalog file: that file, Codex not asked.
    const profile = path.join(root, 'profile.toml');
    writeFileSync(profile, `model_catalog_json = "${catalog}"\nmodel = "a"\n`);
    staged = stage(root, { DEBUG: bundled }, profile);
    assert.deepEqual(JSON.parse(staged.copy), expected());
    assert.deepEqual(staged.calls, []);
    // A profile naming a provider: Codex's catalog for it.
    writeFileSync(profile, `model_provider = 'gateway'\n[model_providers.gateway]\nname = "x"\n`);
    staged = stage(root, { DEBUG: catalog }, profile);
    assert.deepEqual(staged.calls, ['-c model_provider=gateway debug models']);
    assert.deepEqual(JSON.parse(staged.copy), expected());
  } finally { rmSync(root, { recursive: true, force: true }); }
});
