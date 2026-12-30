import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Many scripts under scripts/ are opt-in specials that nothing runs on CI (real SSH hosts,
// real model requests). native-ssh-continue.mjs failed to parse from 0.2.0 on ("Identifier
// 'folder' has already been declared") and nobody noticed. This runs Node's own parser
// (V8 early errors, one child with VM modules enabled) on every .mjs/.cjs under
// scripts/, subfolders included. Nothing executes; it needs no POSIX tools, so Windows runs it.
const scripts = fileURLToPath(new URL('../scripts/', import.meta.url));
const env = { ...process.env };
delete env.NODE_OPTIONS; // tsx's loader is not needed to parse plain JavaScript.

/** Parse only, without linking, loading dependencies, or running any target.
 * Pass paths on stdin to avoid Windows command-line limits. CommonJS has a function scope. */
function failures(files: string[], label = (file: string) => file): string[] {
  const program = `
    const vm = require('node:vm');
    const { readFileSync } = require('node:fs');
    const errors = [];
    for (const file of JSON.parse(readFileSync(0, 'utf8'))) {
      const source = readFileSync(file, 'utf8');
      try {
        if (file.endsWith('.mjs')) new vm.SourceTextModule(source, { identifier: file });
        else vm.compileFunction(source, ['exports', 'require', 'module', '__filename', '__dirname'], { filename: file });
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        errors.push([file, String(error)]);
      }
    }
    process.stdout.write(JSON.stringify(errors));
  `;
  const output = execFileSync(process.execPath, ['--experimental-vm-modules', '--no-warnings', '--input-type=commonjs', '-e', program],
    { env, input: JSON.stringify(files), encoding: 'utf8', timeout: 30_000 });
  return (JSON.parse(output) as [string, string][]).map(([file, error]) => `${label(file)}: ${error}`).sort();
}

test('the check rejects a redeclared const and accepts valid ES modules and CommonJS', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lectern-parse-'));
  try {
    const write = (name: string, source: string) => { writeFileSync(path.join(dir, name), source); return path.join(dir, name); };
    const bad = write('redeclared.mjs', "const folder = 1;\nawait Promise.resolve();\nconst folder = 2;\n");
    const good = [write('ok.mjs', "import path from 'node:path';\nexport const x = path.sep;\nawait 0;\n"), write('ok.cjs', "module.exports = require('node:path').sep;\n")];
    good.push(write('manual.mjs', "import './does-not-exist.mjs'; throw Error('must never execute');"),
      write('manual.cjs', "return; throw Error('must never execute');"));
    const badScript = write('script.cjs', "export default 42;");
    const found = failures([bad, ...good, badScript], file => path.basename(file));
    assert.equal(found.length, 2, found.join('\n'));
    assert.match(found[1], /^script\.cjs: SyntaxError:/);
    assert.match(found[0], /^redeclared\.mjs: [\s\S]*SyntaxError: Identifier 'folder' has already been declared/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every .mjs and .cjs under scripts/ parses', { timeout: 120_000 }, () => {
  const files = readdirSync(scripts, { recursive: true, encoding: 'utf8' })
    .filter(file => /\.[mc]js$/.test(file) && !file.split(/[\\/]/).includes('node_modules'))
    .map(file => file.split(path.sep).join('/')).sort();
  for (const expected of ['native-ssh-continue.mjs', 'cc-matrix/app.mjs', 'fixtures/electron.mjs', 'mac-sign.cjs']) assert.ok(files.includes(expected), `${expected} is checked`);
  assert.deepEqual(failures(files.map(file => path.join(scripts, file)), file => path.relative(scripts, file).split(path.sep).join('/')), []);
});
