// The packaged app carries no node_modules: vite and esbuild bundle the npm packages it uses.
// Their licences travel with the bundles instead, as a text file next to each one.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const licenceFile = /^(?:licen[cs]e|copying)(?:[-.][\w.-]*)?$/i;

/** The package directories (…/node_modules/<name> or …/node_modules/@scope/<name>) the modules belong to. */
export function packageDirectories(moduleIds) {
  const directories = new Set();
  for (const id of moduleIds) {
    const parts = id.replace(/^\0/, '').split(/[?#]/)[0].replace(/\\/g, '/').split('/');
    const index = parts.lastIndexOf('node_modules');
    if (index < 0 || index + 1 >= parts.length - 1) continue;
    directories.add(parts.slice(0, index + (parts[index + 1].startsWith('@') ? 3 : 2)).join('/'));
  }
  return [...directories];
}

/** Each bundled package's name, version and licence text, sorted by name. */
export function thirdPartyLicenses(moduleIds) {
  const packages = packageDirectories(moduleIds).map(directory => {
    const manifest = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
    const file = readdirSync(directory).sort().find(name => licenceFile.test(name));
    const person = value => typeof value === 'string' ? value : value?.name;
    const source = typeof manifest.repository === 'string' ? manifest.repository : manifest.repository?.url;
    const text = file ? readFileSync(path.join(directory, file), 'utf8').trim()
      : [`${manifest.license ?? 'No'} licence; the package ships no licence file.`,
        manifest.author && `Author: ${person(manifest.author)}`, source && `Source: ${source}`].filter(Boolean).join('\n');
    return { name: manifest.name, version: manifest.version, license: manifest.license, text };
  });
  const unique = [...new Map(packages.map(entry => [`${entry.name}@${entry.version}`, entry])).values()];
  return unique.sort((a, b) => a.name.localeCompare(b.name, 'en') || a.version.localeCompare(b.version, 'en'));
}

/** The text of third-party-licenses.txt for one bundle ("main process", "interface"). */
export function thirdPartyNotice(moduleIds, part) {
  const packages = thirdPartyLicenses(moduleIds);
  const sections = packages.map(entry => `${entry.name} ${entry.version} (${entry.license ?? 'unknown'})\n\n${entry.text}\n`);
  return [`Lectern's ${part} includes the following ${packages.length} npm packages, under these licences.\n`,
    ...sections].join(`\n${'-'.repeat(72)}\n\n`);
}
