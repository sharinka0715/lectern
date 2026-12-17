// A Codex CLI conversation's settings file (src/codex/settings-file.ts): the status line read out of TOML on the target,
// the file staged as a profile (a private copy linked into CODEX_HOME, never over a file there), the watcher that takes
// it away once Codex is gone, the sweep, and Codex's own check output read back. The check messages are Codex CLI
// 0.177.3's, sandbox-probed (scratch/codex/impl/settings-probe/p2-check.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CODEX_STATUS_LINE_AWK, codexCheckScript, codexInspectScript, codexInspection, codexProfileName, codexProfileWatch, codexStageScript, codexUnstageScript,
  parseCodexCheck, parseCodexStage, statusLineValue } from '../src/codex/settings-file';
import { CODEX_STATUS_ITEMS, codexLaunchArgs } from '../src/codex/backend';
import { setLocale } from '../src/shared/i18n';

/** These run their command in /bin/sh with awk (the target's shell): Windows has neither as the target does. */
const posix = process.platform === 'win32' && 'POSIX sh and awk';

setLocale('zh-CN');
const ID = '0b9c6d1e-2f3a-4b5c-8d6e-7f8091a2b3c4';
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'lectern-codex-settings-')));
test.after(() => rmSync(root, { recursive: true, force: true }));
let worlds = 0;
/** A HOME with a CODEX_HOME and a TMPDIR of its own, and a shell in it. */
function world() {
  const home = path.join(root, `w${++worlds}`), codexHome = path.join(home, '.codex'), tmp = path.join(home, 'tmp');
  mkdirSync(codexHome, { recursive: true }); mkdirSync(tmp);
  const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, CODEX_HOME: codexHome, TMPDIR: tmp, LC_ALL: 'C' };
  const sh = (script: string, extra: Record<string, string> = {}) => {
    const result = spawnSync('/bin/sh', ['-c', script], { env: { ...env, ...extra }, cwd: home, encoding: 'utf8' });
    return result.stdout;
  };
  return { home, codexHome, tmp, env, sh, file: (name: string, text: string) => { const file = path.join(home, name); writeFileSync(file, text); return file; } };
}
const awk = (text: string) => spawnSync('awk', [CODEX_STATUS_LINE_AWK], { input: text, encoding: 'utf8', env: { LC_ALL: 'C' } }).stdout;

test('the status line is read out of the TOML as written: a [tui] table, a dotted key, arrays over lines', { skip: posix }, () => {
  assert.equal(awk('model = "x"\n[tui]\nstatus_line = ["model", "git-branch"]\n'), '["model", "git-branch"]\n');
  assert.deepEqual(statusLineValue(awk('[ tui ] # mine\nstatus_line = [\n  "model", # first\n  \'run-state\',\n  "a]b#c",\n]\nother = 1\n')), ['model', 'run-state', 'a]b#c']);
  assert.deepEqual(statusLineValue(awk('tui.status_line = ["thread-id"]\n')), ['thread-id']);
  assert.deepEqual(statusLineValue(awk('"tui"."status_line" = ["x\\"y"]\n')), ['x"y']);
  // Another table's key, a deeper table, an array of tables: not Codex's status line.
  assert.equal(awk('[model_providers.x]\nstatus_line = ["model"]\n[tui.notifications]\nstatus_line = ["a"]\n[[tui]]\nstatus_line = ["b"]\n'), '');
  assert.equal(awk('[tui]\ntheme = "dark"\n'), '');
  // Not an array: given as written (Codex refuses it at its check).
  assert.equal(statusLineValue(awk('[tui]\nstatus_line = "model" # x\n')), '"model"');
});

test('the inspection: the file\'s state, then the status lines Lectern\'s replaces, in config.toml and in the file', { skip: posix }, () => {
  const w = world();
  writeFileSync(path.join(w.codexHome, 'config.toml'), 'model = "gpt"\n[tui]\nstatus_line = ["model", "current-dir"]\n');
  const custom = w.file('chat.toml', '[tui]\nstatus_line = ["model"]\ntheme = "x"\n');
  const read = (file: string | null, user = true) => codexInspection(w.sh(codexInspectScript(file, user)), file, CODEX_STATUS_ITEMS);
  const { error, overrides } = read('~/chat.toml');
  assert.equal(error, undefined);
  assert.deepEqual(overrides.map(source => [source.file, source.items.map(item => [item.key, item.userValue])]), [
    [path.join(w.codexHome, 'config.toml'), [['tui.status_line', '["model","current-dir"]']]],
    ['~/chat.toml', [['tui.status_line', '["model"]']]]]);
  assert.equal(overrides[0].items[0].lecternValue, JSON.stringify(CODEX_STATUS_ITEMS));
  // Not a launch: config.toml is not compared; the same items as Lectern's are no override.
  writeFileSync(custom, `tui.status_line = ${JSON.stringify(CODEX_STATUS_ITEMS)}\n`);
  assert.deepEqual(read(custom, false).overrides, []);
  assert.deepEqual(read(null).overrides.map(source => source.file), [path.join(w.codexHome, 'config.toml')]);
  assert.equal(read('~/missing.toml').error, '配置文件不存在。');
  assert.equal(read(w.home).error, '配置路径必须指向普通文件。');
  writeFileSync(custom, 'x'.repeat(1024 * 1024 + 1));
  assert.equal(read(custom).error, '配置文件超过 1 MiB。');
});

test('staging: a private copy (0600, in a 0700 folder) linked into CODEX_HOME as lectern-<uuid>, never over a file there', { skip: posix }, () => {
  const w = world();
  const file = w.file('my settings.toml', 'model = "gpt-fake-mini"\n');
  const profile = parseCodexStage(w.sh(codexStageScript('~/my settings.toml', ID)), ID);
  const link = path.join(w.codexHome, `lectern-${ID}.config.toml`), copy = path.join(w.tmp, `lectern-settings-${process.getuid!()}`, `codex-${ID}.config.toml`);
  assert.deepEqual(profile, { name: codexProfileName(ID), link, copy });
  assert.equal(readlinkSync(link), copy);
  assert.equal(readFileSync(link, 'utf8'), readFileSync(file, 'utf8'));
  assert.equal(statSync(copy).mode & 0o777, 0o600);
  assert.equal(statSync(path.dirname(copy)).mode & 0o777, 0o700);
  // The same name taken (by anything): refused, the file there left as it was.
  rmSync(link); writeFileSync(link, 'mine = 1\n');
  assert.throws(() => parseCodexStage(w.sh(codexStageScript('~/my settings.toml', ID)), ID), /无法在 CODEX_HOME 里建立指向私有副本的 profile/);
  assert.equal(readFileSync(link, 'utf8'), 'mine = 1\n');
  assert.ok(!existsSync(copy), 'its copy went with the refusal');
  rmSync(link);
  // Taken away (a launch that did not start, a check): Lectern's copy and link only.
  const again = parseCodexStage(w.sh(codexStageScript(file, ID)), ID);
  // Its Codex still running (a start that timed out): left to the watcher.
  writeFileSync(`${copy}.pid`, `${process.pid}\n`);
  w.sh(codexUnstageScript(again));
  assert.ok(existsSync(link) && existsSync(copy));
  rmSync(`${copy}.pid`);
  w.sh(codexUnstageScript(again));
  assert.ok(!existsSync(link) && !existsSync(copy));
  assert.equal(codexUnstageScript({ name: 'work' }), ':');
});

test('staging: a profile CODEX_HOME already has is used by its name; a file that is not there is said so', { skip: posix }, () => {
  const w = world();
  writeFileSync(path.join(w.codexHome, 'work-2.config.toml'), 'model = "x"\n');
  assert.deepEqual(parseCodexStage(w.sh(codexStageScript('~/.codex/work-2.config.toml', ID)), ID), { name: 'work-2' });
  // Not a profile's name (a dot), or not in CODEX_HOME: a copy.
  writeFileSync(path.join(w.codexHome, 'a.b.config.toml'), '');
  assert.ok(parseCodexStage(w.sh(codexStageScript('~/.codex/a.b.config.toml', ID)), ID).link);
  assert.throws(() => parseCodexStage(w.sh(codexStageScript('~/none.toml', ID)), ID), /配置文件不存在/);
  rmSync(w.codexHome, { recursive: true });
  w.file('x.toml', '');
  assert.throws(() => parseCodexStage(w.sh(codexStageScript('~/x.toml', ID)), ID), /CODEX_HOME 不存在或不可写/);
  assert.throws(() => parseCodexStage('l:lectern-x\n/a\n/b', ID));
  assert.throws(() => parseCodexStage(`l:${codexProfileName(ID)}\nrelative/lectern-${ID}.config.toml\n/x/codex-${ID}.config.toml`, ID));
});

test('the sweep: links whose copy is gone, whose Codex is gone, or never started a day on; a live one stays', { skip: posix }, () => {
  const w = world();
  const ids = ['1', '2', '3', '4'].map(n => `${n}${ID.slice(1)}`);
  const staged = ids.map(id => parseCodexStage(w.sh(codexStageScript(w.file(`${id}.toml`, 'model = "m"\n'), id)), id));
  rmSync(staged[0].copy!);                                              // /tmp cleared
  writeFileSync(`${staged[1].copy}.pid`, '999999999\n');                // its Codex gone
  writeFileSync(`${staged[2].copy}.pid`, `${process.pid}\n`);           // its Codex running
  spawnSync('touch', ['-t', '202001010000', staged[3].copy!]);         // staged, never started
  parseCodexStage(w.sh(codexStageScript(w.file('next.toml', ''), ID)), ID);
  assert.deepEqual(staged.map(profile => existsSync(profile.link!) || lstatSync(profile.link!, { throwIfNoEntry: false }) !== undefined), [false, false, true, false]);
  assert.deepEqual(staged.map(profile => existsSync(profile.copy!)), [false, false, true, false]);
  // Someone else's link in CODEX_HOME by the same pattern but elsewhere: not Lectern's, left.
  symlinkSync('/etc/hostname', path.join(w.codexHome, `lectern-${ids[0]}.config.toml`));
  parseCodexStage(w.sh(codexStageScript(w.file('n2.toml', ''), ids[1])), ids[1]);
  assert.equal(readlinkSync(path.join(w.codexHome, `lectern-${ids[0]}.config.toml`)), '/etc/hostname');
});

test('the pane\'s watcher: Codex\'s pid by the copy, both gone soon after it exits; another CODEX_HOME in the pane stops the start', { skip: posix }, async () => {
  const w = world();
  const profile = parseCodexStage(w.sh(codexStageScript(w.file('p.toml', 'model = "m"\n'), ID)), ID);
  const started = Date.now();
  // `exec sleep` stands for `exec codex`: the shell's pid is the process the watcher waits for.
  const run = spawnSync('/bin/sh', ['-c', `${codexProfileWatch(profile, 'no profile')}exec sleep 1`], { env: w.env, encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.match(readFileSync(`${profile.copy}.pid`, 'utf8'), /^\d+\n$/);
  assert.ok(existsSync(profile.link!), 'kept while Codex runs');
  for (const end = Date.now() + 8000;
    (existsSync(profile.copy!) || lstatSync(profile.link!, { throwIfNoEntry: false }) || existsSync(`${profile.copy}.pid`)) && Date.now() < end;)
    await new Promise(resolve => setTimeout(resolve, 200));
  assert.ok(!existsSync(profile.copy!) && !lstatSync(profile.link!, { throwIfNoEntry: false }) && !existsSync(`${profile.copy}.pid`), 'gone after it exited');
  assert.ok(Date.now() - started < 8000);
  const other = parseCodexStage(w.sh(codexStageScript(w.file('q.toml', ''), ID)), ID);
  const refused = spawnSync('/bin/sh', ['-c', `${codexProfileWatch(other, 'no profile')}exec true`], { env: { ...w.env, CODEX_HOME: path.join(w.home, 'elsewhere') }, encoding: 'utf8' });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /no profile/);
  assert.equal(codexProfileWatch({ name: 'work' }, 'x'), '');
});

/** Codex 0.177.3's own words, as the check printed them (the probe's sandbox paths). */
const STAGED = `l:${codexProfileName(ID)}\n/home/u/.codex/${codexProfileName(ID)}.config.toml\n/tmp/lectern-settings-0/codex-${ID}.config.toml`;
const said = (text: string) => `${STAGED}\0${text}`;
test('Codex\'s check read back: loaded (its terminal check), or its complaint at the user\'s file with line and column', () => {
  assert.deepEqual(parseCodexCheck(said('Error: stdin is not a terminal\n'), '~/chat.toml', ID), { ok: true });
  assert.deepEqual(parseCodexCheck(said(`Error loading config.toml:\n/home/u/.codex/${codexProfileName(ID)}.config.toml:1:1: unknown configuration field \`bogus_key\`\n  |\n1 | bogus_key = 1\n  | ^\n`), '~/chat.toml', ID),
    { issues: [{ file: '~/chat.toml', path: '1:1', message: 'unknown configuration field `bogus_key`' }] });
  assert.deepEqual(parseCodexCheck(said(`Error loading config.toml:\n/home/u/.codex/${codexProfileName(ID)}.config.toml:1:24: invalid type: string "abc", expected i64\n  |\n1 | model_context_window = "abc"\n`), '~/c.toml', ID).issues?.[0],
    { file: '~/c.toml', path: '1:24', message: 'invalid type: string "abc", expected i64' }, 'the quoted source line stays out');
  // Another layer's fault (config.toml): its own file.
  assert.equal(parseCodexCheck(said('Error loading config.toml:\n/home/u/.codex/config.toml:3:1: unknown configuration field `x`\n'), '~/c.toml', ID).issues?.[0].file, '/home/u/.codex/config.toml');
  assert.deepEqual(parseCodexCheck(said('Error loading configuration: legacy `profile = "x"` config is no longer supported; use `--profile x` with `x.config.toml` instead\n'), '~/c.toml', ID).issues,
    [{ file: '~/c.toml', path: '', message: 'legacy `profile = "x"` config is no longer supported; use `--profile x` with `x.config.toml` instead' }]);
  assert.deepEqual(parseCodexCheck(said('Error loading configuration: No such file or directory (os error 2)\n'), '~/c.toml', ID).issues?.[0].message, 'No such file or directory (os error 2)');
  assert.match(parseCodexCheck(said(''), '~/c.toml', ID).issues?.[0].message ?? '', /Codex CLI 没有给出校验结果/);
  // A profile of the user's own, its path in Codex's words is theirs.
  assert.equal(parseCodexCheck('p:work\0Error loading config.toml:\n/home/u/.codex/work.config.toml:2:1: unknown configuration field `y`\n', '~/.codex/work.config.toml', ID).issues?.[0].file, '~/.codex/work.config.toml');
  assert.throws(() => parseCodexCheck('e:m\0', '~/c.toml', ID), /配置文件不存在/);
});

test('the check runs Codex once with the launch\'s arguments, stdin not a terminal, and takes the copy away', { skip: posix }, () => {
  const w = world();
  const bin = path.join(w.home, 'fake-codex');
  // A stand-in that says what it was given and where its profile was, as Codex would stop: at its terminal check.
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$*" > "$HOME/args"; [ -t 0 ] && exit 9\ncat "$CODEX_HOME/$3.config.toml" > "$HOME/seen"; echo 'Error: stdin is not a terminal' >&2; exit 1\n`, { mode: 0o755 });
  const file = w.file('c.toml', 'model = "m"\n');
  const output = w.sh(codexCheckScript(bin, file, ID, codexLaunchArgs()));
  assert.deepEqual(parseCodexCheck(output, file, ID), { ok: true });
  assert.equal(readFileSync(path.join(w.home, 'args'), 'utf8').trim(), `--strict-config --profile ${codexProfileName(ID)} ${codexLaunchArgs().join(' ')}`);
  assert.equal(readFileSync(path.join(w.home, 'seen'), 'utf8'), 'model = "m"\n');
  assert.ok(!lstatSync(path.join(w.codexHome, `${codexProfileName(ID)}.config.toml`), { throwIfNoEntry: false }), 'the link went');
});
