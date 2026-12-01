import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

const renderer = new URL('../src/renderer/', import.meta.url);

test('renderer stylesheet colors come from tokens outside the paper defaults and media exceptions', () => {
  const failures: string[] = [];
  for (const folder of ['', 'theme/']) {
    const directory = new URL(folder, renderer);
    for (const file of readdirSync(directory).filter(name => name.endsWith('.css'))) {
      const css = readFileSync(new URL(file, directory), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, comment => comment.replace(/[^\n]/g, ' '));
      const colorEnd = file === 'styles.css' ? css.indexOf('}', css.indexOf(':root {')) : -1;
      const colorStart = colorEnd >= 0 ? css.indexOf('  --rail:') : -1;
      let offset = 0;
      css.split('\n').forEach((source, index) => {
        const inDefaults = colorStart >= 0 && offset >= colorStart && offset < colorEnd;
        offset += source.length + 1;
        if (inDefaults) return;
        let line = source.replace(/rgb\(\s*var\(--shadow-rgb\)\s*\/\s*[\d.]+%\s*\)/gi, '');
        if (file === 'artifacts.css') {
          if (line.trimStart().startsWith('.chat-image-dialog::backdrop {')) line = line.replace('rgb(30 24 16 / 55%)', '');
          if (line.trimStart().startsWith('.artifact-video video {')) line = line.replace('#000', '');
        }
        if (/#(?:[a-f0-9]{3,8})\b|\b(?:rgba?|hsl)\s*\(/i.test(line)) failures.push(folder + file + ':' + (index + 1) + ': ' + source.trim());
      });
    }
  }
  assert.deepEqual(failures, []);
});
