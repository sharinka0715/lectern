import { build } from 'esbuild';
import { cp } from 'node:fs/promises';
await build({
  entryPoints: { index: 'src/main/index.ts', preload: 'src/main/preload.ts', 'pet-preload': 'src/main/pet-preload.ts' },
  bundle: true, platform: 'node', format: 'cjs', target: 'node22',
  outdir: 'dist/main', outExtension: { '.js': '.cjs' }, external: ['electron'],
  sourcemap: true,
});
await cp('build/pets', 'dist/pets', { recursive: true });
