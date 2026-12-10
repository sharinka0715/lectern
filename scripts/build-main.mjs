import { build } from 'esbuild';
import { cp, writeFile } from 'node:fs/promises';
import { thirdPartyNotice } from './third-party-licenses.mjs';
// Source maps stay in dist/ for debugging; the package leaves them out (build.files). Nothing reads them at run
// time: Node maps only files loaded after source maps are enabled, and the main process is this one bundle.
const { metafile } = await build({
  entryPoints: { index: 'src/main/index.ts', preload: 'src/main/preload.ts', 'pet-preload': 'src/main/pet-preload.ts' },
  bundle: true, platform: 'node', format: 'cjs', target: 'node22',
  outdir: 'dist/main', outExtension: { '.js': '.cjs' }, external: ['electron'],
  sourcemap: true, metafile: true,
});
const bundled = Object.values(metafile.outputs).flatMap(output => Object.entries(output.inputs))
  .filter(([, input]) => input.bytesInOutput > 0).map(([file]) => file);
await writeFile('dist/main/third-party-licenses.txt', thirdPartyNotice(bundled, 'main process'));
await cp('build/pets', 'dist/pets', { recursive: true });
