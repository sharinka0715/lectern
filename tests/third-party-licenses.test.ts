import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { packageDirectories, thirdPartyLicenses, thirdPartyNotice } from '../scripts/third-party-licenses.mjs';

const modules = fileURLToPath(new URL('../node_modules/', import.meta.url)).replace(/\\/g, '/');

test('bundled modules map to their npm packages: scoped, nested, Windows paths, queries; virtual and own modules are skipped', () => {
  assert.deepEqual(packageDirectories([
    'node_modules/yauzl/index.js', 'node_modules/yauzl/fd-slicer.js',
    '/repo/node_modules/@xterm/xterm/lib/xterm.mjs', '/repo/node_modules/@xterm/xterm/css/xterm.css?inline',
    '/repo/node_modules/a/node_modules/b/lib/index.js', 'C:\\repo\\node_modules\\react\\index.js',
    '\0/repo/node_modules/katex/dist/katex.mjs?commonjs-proxy',
    '/repo/src/renderer/App.tsx', '\0vite/preload-helper.js',
  ]), ['node_modules/yauzl', '/repo/node_modules/@xterm/xterm', '/repo/node_modules/a/node_modules/b', 'C:/repo/node_modules/react',
    '/repo/node_modules/katex']);
});

test('each bundled package brings its licence text, or its licence, author and source when it ships no licence file', () => {
  const packages = thirdPartyLicenses([`${modules}saxes/saxes.js`, `${modules}react/index.js`, `${modules}react/jsx-runtime.js`,
    `${modules}@xterm/xterm/lib/xterm.mjs`]);
  assert.deepEqual(packages.map(entry => [entry.name, entry.license]), [['@xterm/xterm', 'MIT'], ['react', 'MIT'], ['saxes', 'ISC']]);
  assert.match(packages[1].text, /^MIT License\s+Copyright \(c\) Meta Platforms/);
  assert.match(packages[2].text, /^ISC licence; the package ships no licence file\.\nAuthor: Louis-Dominique Dubeau .+\nSource: https:\/\/github\.com\/lddubeau\/saxes/);
  const notice = thirdPartyNotice([`${modules}react/index.js`], 'interface');
  assert.match(notice, /^Lectern's interface includes the following 1 npm packages, under these licences\.\n\n-{72}\n\nreact \d+\.\d+\.\d+ \(MIT\)\n\nMIT License/);
});

test('the package carries the bundles alone: no runtime dependencies for electron-builder to copy into app.asar, no source maps', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  // vite and esbuild bundle every npm package the app uses (the main process keeps only electron external).
  assert.equal(manifest.dependencies, undefined, 'bundled packages belong in devDependencies');
  assert.deepEqual(manifest.build.files, ['dist/**/*', '!**/*.map', 'package.json']);
  assert.match(readFileSync(new URL('../scripts/build-main.mjs', import.meta.url), 'utf8'), /external: \['electron'\]/);
});
