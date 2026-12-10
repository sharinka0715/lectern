import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { thirdPartyNotice } from './scripts/third-party-licenses.mjs';

// The packaged app has no node_modules: the npm packages ship inside these bundles, with their licences beside them.
const licences: Plugin = {
  name: 'third-party-licenses',
  apply: 'build',
  generateBundle(_options, bundle) {
    const modules = Object.values(bundle).flatMap(chunk => chunk.type === 'chunk' ? chunk.moduleIds : []);
    this.emitFile({ type: 'asset', fileName: 'third-party-licenses.txt', source: thirdPartyNotice(modules, 'interface') });
  },
};

export default defineConfig(({ command }) => ({
  base: './',
  plugins: [react(), licences, {
    // Chromium reads WOFF2: KaTeX's WOFF and TrueType copies of each font would only add ~1 MB.
    name: 'katex-woff2-only',
    enforce: 'pre' as const,
    transform: (code: string, id: string) => id.replace(/\\/g, '/').split('?')[0].endsWith('/katex/dist/katex.min.css')
      ? code.replace(/,url\(fonts\/[\w-]+\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g, '') : undefined,
  }, ...(command === 'serve' ? [{
    name: 'local-dev-csp',
    transformIndexHtml: { order: 'post' as const, handler: (html: string) => html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'") },
  }] : [])],
  // Fonts are never inlined as data: URLs: the CSP's font-src 'self' blocks them (KaTeX_Size3 is under 4 KiB).
  build: { outDir: 'dist/renderer', emptyOutDir: true, rollupOptions: { input: { main: 'index.html', pet: 'pet.html' } },
    assetsInlineLimit: (file: string) => /\.(?:woff2?|ttf|otf)$/.test(file) ? false : undefined },
  server: { host: '127.0.0.1' },
}));
