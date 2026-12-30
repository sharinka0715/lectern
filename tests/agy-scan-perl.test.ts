// The scans a read runs on the target over everything before its window and over the window itself, in awk (AGY_INDEX_AWK
// with AGY_STATE_AWK, STEP_ENDS_AWK) and in Perl (AGY_LINES_BEFORE_PERL, STEP_ENDS_PERL, which macOS targets run: their
// awk reads 15–40 times slower), print the same bytes: over every agy sample, with lines longer than a first read, over
// lines made to tell them apart (no index, keys out of order, CR, no newline at the end, every goal and task rule, more
// rows than each keeps), at every limit, and through the shell (linesBefore, stepEndsScript) with a PERL5OPT or
// PERL_UNICODE that would make Perl count characters. Here the awk is this machine's (mawk, gawk; BWK awk on macOS).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGY_INDEX_AWK, AGY_LINES_BEFORE_PERL, AGY_STATE_AWK, byteRange, linesBefore } from '../src/agy/read';
import { PERL_FROM, STEP_ENDS_AWK, STEP_ENDS_PERL, perlOr, stepEndsScript } from '../src/agy/step-times';
import { quoteShell as q } from '../src/backend/transport';

const perl = process.platform !== 'win32' && spawnSync('sh', ['-c', 'command -v perl']).status === 0;
const skip = process.platform === 'win32' ? 'POSIX shell' : !perl && 'no Perl';
const sh = (script: string, input?: Buffer, env: NodeJS.ProcessEnv = process.env) =>
  execFileSync('/bin/sh', ['-c', script], { input, env, maxBuffer: 64 * 1024 * 1024 });
const awkLines = (input: Buffer, limit: string) => sh(`LC_ALL=C awk -v limit=${limit} '${`${AGY_INDEX_AWK}\n${AGY_STATE_AWK}`.replace(/'/g, `'"'"'`)}'`, input);
// Perl reads the file itself (as linesBefore has it), and stops at the limit: no input to write it.
const scratch = mkdtempSync(join(tmpdir(), 'lectern-agy-scan-')), written = new WeakMap<Buffer, string>();
after(() => rmSync(scratch, { recursive: true, force: true }));
const fileOf = (data: Buffer) => {
  let file = written.get(data);
  if (!file) { file = join(scratch, `input-${readdirSync(scratch).length}`); writeFileSync(file, data); written.set(data, file); }
  return file;
};
const perlLines = (input: Buffer, limit: string) => execFileSync('perl', ['-C0', '-e', AGY_LINES_BEFORE_PERL, fileOf(input), limit], { env: { ...process.env, LC_ALL: 'C', PERL5OPT: '' } });
const awkEnds = (input: Buffer, extra: string) => sh(`LC_ALL=C awk -v EXTRA='${extra}' '${STEP_ENDS_AWK.replace(/'/g, `'"'"'`)}'`, input);
const perlEnds = (input: Buffer, extra: string) => execFileSync('perl', ['-C0', '-e', STEP_ENDS_PERL, extra], { input, env: { ...process.env, LC_ALL: 'C', PERL5OPT: '' } });

const samples = new URL('./fixtures/agy/', import.meta.url);
/** A sample as agy writes it (two were rewritten with a space after each colon). */
const fixture = (name: string) => Buffer.from(readFileSync(new URL(name, samples), 'utf8').split('\n')
  .map(line => line.startsWith('{"step_index": ') ? JSON.stringify(JSON.parse(line)) : line).join('\n'));
/** `data` with line `line` made `bytes` longer before its content (as agy-read-modes pads one). */
function padded(data: Buffer, line: number, bytes: number) {
  const lines = data.toString('utf8').split('\n'), padding = `"lectern_padding":"${'x'.repeat(bytes)}",`;
  const at = lines[line].indexOf(',"content":');
  lines[line] = at > 0 ? `${lines[line].slice(0, at + 1)}${padding}${lines[line].slice(at + 1)}` : lines[line].replace(/\}$/, `,${padding.slice(0, -1)}}`);
  return Buffer.from(lines.join('\n'));
}
/** Lines that tell the scans apart where they could differ: each rule of the index, the goal and task rows and the step
 * ends, on lines with and without what it looks for, more goal and task rows than each keeps, a CR, non-ASCII, and no
 * newline after the last line. */
function edges(): Buffer {
  const step = (index: number | string, type: string, rest = '', status = 'DONE') => `{"step_index":${index},"type":"${type}","status":"${status}","created_at":"2026-12-01T00:00:00Z"${rest}}`;
  const calls = (...names: string[]) => `,"tool_calls":[${names.map(name => `{"name":"${name}","args":"{\\"CommandLine\\":\\"ls\\"}"}`).join(',')}]`;
  const explicit = (text: string) => `,"source":"USER_EXPLICIT","content":"<USER_REQUEST>\\n${text}\\n</USER_REQUEST>"`;
  const lines = ['', 'not json', '{"type":"USER_INPUT","content":"no index"}',
    step(0, 'USER_INPUT', explicit('/compact')), step(1, 'CHECKPOINT', ',"content":"summary"'),
    step('007', 'USER_INPUT', explicit('/compact focus')), step(2, 'USER_INPUT', explicit('/compactly')),
    step(3, 'USER_INPUT', ',"source":"SYSTEM","content":"<USER_REQUEST>\\n/compact\\n"'), step(4, 'USER_INPUT', ',"source":"USER_EXPLICIT","content":"<USER_REQUEST>\\n/compact"'),
    step(5, 'SYSTEM_MESSAGE', ',"content":"Stop hook blocked termination. Original request: 测试通过"'),
    step(6, 'PLANNER_RESPONSE', ',"content":"完成 <!-- GOAL_COMPLETE -->","thinking":"想一想"'),
    step(7, 'PLANNER_RESPONSE', `,"content":"runs"${calls('run_command', 'view_file', 'schedule')}`),
    step(8, 'PLANNER_RESPONSE', `,"content":"timer"${calls('schedule')}`, 'CANCELED'),
    step(9, 'PLANNER_RESPONSE', `,"content":"${'y'.repeat(5000)}"${calls('run_command')}`),
    step(10, 'PLANNER_RESPONSE', `,"content":"x"${calls('run_command')},"after":"${'z'.repeat(5000)}"`),
    step(11, 'SYSTEM_MESSAGE', `,"content":"Stop hook blocked termination ${'w'.repeat(17000)}"`),
    step(12, 'USER_INPUT', `,"source":"USER_EXPLICIT","content":"<USER_REQUEST>\\n/goal ${'v'.repeat(16300)}"`),
    step(19, 'PLANNER_RESPONSE', `,"content":"${'p'.repeat(17000)} <!-- GOAL_COMPLETE -->","thinking":"${'q'.repeat(4000)}"`),
    step(26, 'USER_INPUT', `,"source":"USER_EXPLICIT","content":"<USER_REQUEST>\\nplease do /goal mid\\n</USER_REQUEST>\\n<ADDITIONAL_METADATA>\\n/goal is a [Slash Command]:\\n</ADDITIONAL_METADATA>"`),
    `${step(13, 'GENERIC', ',"content":"result"')}\r`, '{"step_index": 14, "type": "PLANNER_RESPONSE"}',
    '{"type":"PLANNER_RESPONSE","step_index":15,"status":"DONE","content":"keys out of order"}',
    step(16, 'PLANNER_RESPONSE', ',"content":"\\"type\\":\\"CHECKPOINT\\" \\"step_index\\":3"'), step(123456, 'PLANNER_RESPONSE', ',"content":"a large index"'),
    step(17, 'PLANNER_RESPONSE', ',"content":"no status"').replace('"status":"DONE",', ''), step(18, 'PLANNER_RESPONSE', `,"tool_calls":[]`),
    ...Array.from({ length: 6 }, (_, i) => step(20 + i, 'USER_INPUT', explicit(`/goal goal ${i}`))),
    ...Array.from({ length: 40 }, (_, i) => step(30 + i, 'PLANNER_RESPONSE', `,"content":"task ${i}"${calls(i % 3 ? 'run_command' : 'schedule')}`)),
    step(80, 'USER_INPUT', explicit('/compact')), step(81, 'PLANNER_RESPONSE', ',"content":"the last line, no newline after it"')];
  return Buffer.from(lines.join('\n'));
}
/** Where each line starts, and a byte inside it. */
const limits = (data: Buffer) => {
  const out = new Set(['', '1', String(data.length), String(data.length + 5)]);
  for (let at = 0; at < data.length;) {
    out.add(String(at)); out.add(String(at + 1));
    const next = data.indexOf(10, at);
    if (next < 0) break;
    at = next + 1;
  }
  return [...out];
};

/** Every sample, each with a line longer than a read in it, the lines above, and all of them at once. */
function inputs(): [string, Buffer][] {
  const names = readdirSync(samples).filter(name => name.endsWith('.transcript.jsonl')).sort();
  const all = names.map(fixture);
  return [['edges', edges()], ...names.map((name, i): [string, Buffer] => [name, all[i]]),
    ...names.map((name, i): [string, Buffer] => [`${name} padded`, padded(all[i], Math.floor(all[i].toString('utf8').split('\n').length / 2), 300_000)]),
    ['every sample', Buffer.concat(all.map(data => Buffer.concat([data, Buffer.from('\n')])))]];
}
const compare = (label: string, awk: Buffer, perl: Buffer) => {
  if (!awk.equals(perl)) assert.equal(perl.toString('utf8'), awk.toString('utf8'), label);
};

test('agy scans: the index and state rows in Perl are awk\'s, at every limit', { skip }, () => {
  let compared = 0;
  for (const [name, data] of inputs()) {
    // Every limit in the edge lines; in a sample none, the start of its middle line and a byte in it, and its size
    // (macOS's awk reads slowly: a few hundred runs take seconds there).
    const all = limits(data), middle = all.length > 8 ? all.slice(Math.floor(all.length / 2) & ~1).slice(0, 2) : all;
    for (const limit of name === 'edges' ? all : ['', ...middle, String(data.length)]) { compare(`${name}, limit ${limit}`, awkLines(data, limit), perlLines(data, limit)); compared++; }
  }
  // Its input when the file is "-".
  const data = edges();
  compare('from its input', awkLines(data, ''), execFileSync('perl', ['-C0', '-e', AGY_LINES_BEFORE_PERL, '-', ''], { input: data, env: { ...process.env, LC_ALL: 'C', PERL5OPT: '' } }));
  assert.ok(compared > 100);
  // The edge lines leave rows of every kind: goals, tasks, a typed /compact last.
  const rows = perlLines(edges(), '').toString('utf8');
  assert.match(rows, /^G \{"step_index":25,/m);
  assert.match(rows, /^T \{"step_index":69,/m);
  assert.equal(rows.match(/^G /gm)?.length, 4);
  assert.equal(rows.match(/^T /gm)?.length, 32);
  assert.match(perlLines(edges(), String(edges().lastIndexOf(10) + 1)).toString('utf8'), /^L \{"step_index":80,"compact":true\}$/m);
});

test('agy scans: the step ends query in Perl is awk\'s', { skip }, () => {
  const many = Buffer.from(Array.from({ length: 4100 }, (_, i) => `{"step_index":${i * 2},"type":"CHECKPOINT","status":"DONE"}`).join('\n'));
  for (const [name, data] of [...inputs(), ['4100 compactions', many] as [string, Buffer]])
    for (const extra of ['', '3,7', '5,,x,12,7,0012']) compare(`${name}, extra ${extra}`, awkEnds(data, extra), perlEnds(data, extra));
  assert.match(perlEnds(many, '').toString('utf8'), /idx between 0 and 8198$/);
  assert.match(perlEnds(edges(), '').toString('utf8'), /idx in \(1,6,8,19,15,16,123456,18,81\)$/);
});

test('agy scans: through the shell, Perl (byte ranges and step ends past PERL_FROM) counts bytes whatever its environment says; awk and tail below it or with no Perl', { skip }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'lectern-agy-scan-'));
  try {
    const turn = fixture('steps-turn.transcript.jsonl'), file = join(dir, 'transcript.jsonl');
    const data = Buffer.concat([edges(), Buffer.from('\n'), padded(turn, 100, PERL_FROM), Buffer.from('\n'), turn]);
    writeFileSync(file, data);
    // Only what each side needs: no Perl on one PATH, Perl and no awk or tail on the other (its answers are Perl's).
    const tools = (name: string, list: string) => { const bin = join(dir, name); sh(`mkdir ${bin} && for t in ${list}; do ln -s "$(command -v $t)" ${bin}/$t; done`); return bin; };
    const hostile = { ...process.env, PERL5OPT: '-CSDA', PERL_UNICODE: 'SDA', LC_ALL: 'C.UTF-8', LANG: 'C.UTF-8' };
    const noPerl = { ...hostile, PATH: tools('no-perl', 'head tail awk cat') }, onlyPerl = { ...hostile, PATH: tools('only-perl', 'head cat perl') };
    const awkEndsCommand = `LC_ALL=C awk -v EXTRA='3,7' ${q(STEP_ENDS_AWK)}`;
    const ends = (perl: boolean) => `f=${q(file)}\ncat "$f" | ${perl ? perlOr(`${q(STEP_ENDS_PERL)} '3,7'`, awkEndsCommand, String(data.length)) : awkEndsCommand}`;
    const late = data.indexOf(10, data.length - turn.length + 100) + 1;
    for (const start of [1, PERL_FROM - 1, PERL_FROM + 1, Math.floor(data.length / 2), late, data.length]) {
      const script = (perl: boolean) => `f=${q(file)}; start=${start}\n${linesBefore('$start', perl)}`;
      const awk = sh(script(false));
      assert.ok(awk.length > 0, `rows before ${start}`);
      compare(`linesBefore ${start}, Perl`, awk, sh(script(true), undefined, hostile));
      compare(`linesBefore ${start}, no Perl`, awk, sh(script(true), undefined, noPerl));
      compare(`linesBefore ${start}, Perl alone`, awk, sh(script(true), undefined, onlyPerl));
    }
    const awkEnds = sh(ends(false));
    for (const [label, env] of [['Perl', hostile], ['no Perl', noPerl], ['Perl alone', onlyPerl]] as const) compare(`step ends, ${label}`, awkEnds, sh(ends(true), undefined, env));
    // The byte ranges a read takes, from the start, mid-line, past the end, all (none is tail's: macOS's head refuses
    // -c 0, as it did before).
    const big = PERL_FROM + 1000;
    for (const [start, count] of [[3, 10], [0, data.length], [7, big], [data.length - big, big], [data.length - 5, big], [data.length + 3, big]]) {
      const range = (perl: boolean) => `f=${q(file)}; s=${start}; n=${count}\n${byteRange('s', 'n', perl)}`;
      const tail = sh(range(false));
      assert.ok(tail.equals(data.subarray(start, start + count)), `bytes ${start}+${count}`);
      compare(`bytes ${start}+${count}, Perl`, tail, sh(range(true), undefined, hostile));
      compare(`bytes ${start}+${count}, no Perl`, tail, sh(range(true), undefined, noPerl));
      if (count > PERL_FROM) compare(`bytes ${start}+${count}, Perl alone`, tail, sh(range(true), undefined, onlyPerl));
    }
    // stepEndsScript takes the same scan: its query reaches the database step (none here: no rows).
    assert.equal(sh(`HOME=${q(dir)}\n${stepEndsScript('5e1f0c2a-7d3b-4c8e-9a10-000000000001', `cat ${q(file)}`, [3], String(data.length))}`, undefined, onlyPerl).toString(), '[]');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the awk step index preserves exact byte offsets above 4 GiB', { skip: process.platform === 'win32' }, () => {
  // Start the same scan at a large byte position without making CI read a 4 GiB fixture.
  const start = 2 ** 32 + 83;
  const line = '{"step_index":42,"type":"USER_INPUT","content":"中文"}\n';
  const script = AGY_INDEX_AWK + '\nBEGIN { o = ' + start + ' }';
  const rows = sh('LC_ALL=C awk ' + q(script), Buffer.from(line + line)).toString();
  assert.equal(rows, start + ' 42 USER_INPUT 0\n' + (start + Buffer.byteLength(line)) + ' 42 USER_INPUT 0\n');
});
