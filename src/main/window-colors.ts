import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PAPER_CAPTIONS } from '../shared/theme/presets';
import { modes } from '../shared/theme/tokens';
import type { WindowColors } from '../shared/types';

const defaults: WindowColors = {
  light: { background: '#ffffff', ...PAPER_CAPTIONS.light },
  dark: { background: '#202123', ...PAPER_CAPTIONS.dark },
};

export function validateWindowColors(value: unknown): WindowColors {
  const colors = value as WindowColors | null;
  for (const mode of modes) {
    for (const field of ['background', 'caption', 'symbol'] as const) {
      const color = colors?.[mode]?.[field];
      if (typeof color !== 'string' || color.length !== 7 || !/^#[0-9a-f]{6}$/.test(color)) throw new Error('Invalid window colors');
    }
  }
  // Persist only the six validated fields.
  const { background, caption, symbol } = colors!.light;
  const dark = colors!.dark;
  return { light: { background, caption, symbol }, dark: { background: dark.background, caption: dark.caption, symbol: dark.symbol } };
}

export function loadWindowColors(file: string): WindowColors {
  try { return validateWindowColors(JSON.parse(readFileSync(file, 'utf8'))); }
  catch { return defaults; }
}

export function saveWindowColors(file: string, colors: WindowColors): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file + '.tmp', JSON.stringify(colors) + '\n', { mode: 0o600 });
  renameSync(file + '.tmp', file);
}
