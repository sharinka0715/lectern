// node scripts/cc-matrix/versions.mjs [--versions 2.1.329,next] [--json]
// Which Claude Code versions the compatibility matrix runs, read from the npm registry
// at run time so every run follows new releases by itself: the releases the `stable`,
// `latest` and `next` dist-tags point at, each once (two tags often name the same
// release; user, 2026-12-10). CC_MATRIX_VERSIONS or --versions overrides the list
// (comma-separated releases; `latest`, `stable` and `next` resolve through dist-tags).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

const run = promisify(execFile);
export const PACKAGE = '@anthropic-ai/claude-code';
/** The dist-tags the matrix follows, oldest release first as a rule. */
export const DIST_TAGS = ['stable', 'latest', 'next'];

const parse = version => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return match ? match.slice(1).map(Number) : undefined;
};
export function compareVersions(a, b) {
  const x = parse(a), y = parse(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** Pure selection over registry data: the releases `tags` point at, once each, oldest first.
 * A tag on a pre-release or on a version the registry does not list is left out. */
export function selectVersions(published, distTags, tags = DIST_TAGS) {
  const picked = tags.map(tag => distTags[tag]).filter(version => version && parse(version) && published.includes(version));
  return [...new Set(picked)].sort(compareVersions);
}

/** Published versions and dist-tags through npm itself, so the user's registry
 * configuration (mirrors, proxies) applies. */
export async function registryInfo() {
  const { stdout } = await run('npm', ['view', PACKAGE, 'versions', 'dist-tags', '--json'], { maxBuffer: 32 * 1024 * 1024, timeout: 120_000 });
  const info = JSON.parse(stdout);
  return { versions: info.versions ?? [], distTags: info['dist-tags'] ?? {} };
}

/** An explicit list (CLI or CC_MATRIX_VERSIONS) or the dist-tag releases. */
export async function resolveVersions({ list = process.env.CC_MATRIX_VERSIONS, catalog = process.env.CC_MATRIX_CATALOG } = {}) {
  const requested = (list ?? '').split(/[\s,]+/).filter(Boolean);
  // Every shard of a CI run sees the very same selected releases even if npm's
  // tags move between jobs. It never needs to list all published releases again.
  const info = catalog ? JSON.parse(catalog) : await registryInfo();
  if (!requested.length) {
    const versions = selectVersions(info.versions, info.distTags);
    if (!versions.length) throw new Error(`none of the dist-tags ${DIST_TAGS.join(', ')} names a published release: ${JSON.stringify(info.distTags)}`);
    return { versions, distTags: info.distTags, explicit: false };
  }
  const versions = requested.map(entry => {
    const version = Object.hasOwn(info.distTags, entry) ? info.distTags[entry] : entry;
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error(`Not a release version: ${entry}`);
    if (!info.versions.includes(version)) throw new Error(`Claude Code ${entry} is not published on the configured registry`);
    return version;
  });
  return { versions: [...new Set(versions)].sort(compareVersions), distTags: info.distTags, explicit: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const result = await resolveVersions({ list: option('--versions') ?? process.env.CC_MATRIX_VERSIONS });
  // --json prints a JSON array, e.g. for a GitHub Actions matrix.
  if (args.includes('--json')) console.log(JSON.stringify(result.versions));
  else console.log(`${result.versions.join(' ')}\n(${DIST_TAGS.map(tag => `${tag} ${result.distTags[tag]}`).join(', ')})`);
}
