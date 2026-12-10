/** The computer's own fonts: Settings › Appearance › Fonts › System fonts, and what Lectern's fonts fall back to. */
export const SYSTEM_FONT_SANS = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB",\n    "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
export const SYSTEM_FONT_MONO = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';
/** Lectern's own fonts (renderer/fonts/fonts.css, packaged with the app): Inter for Latin, HarmonyOS Sans SC for Chinese,
 * JetBrains Mono for code, so the interface looks the same on every platform. The default, and the stylesheet's. */
export const DEFAULT_FONT_SANS = '"Lectern Sans", "Lectern Sans SC", ' + SYSTEM_FONT_SANS;
export const DEFAULT_FONT_MONO = '"Lectern Mono", "Lectern Sans SC", ' + SYSTEM_FONT_MONO;

export type FontSource = 'lectern' | 'system';
export const fontSources: readonly FontSource[] = ['lectern', 'system'];
export const normalizeFontSource = (value: unknown): FontSource => value === 'system' ? 'system' : 'lectern';

/** The --font-sans and --font-mono stacks: a font named in Settings first, then the chosen set (Lectern's or the system's). */
export function fontStacks(source: FontSource, uiFont = '', monoFont = '') {
  const [sans, mono] = source === 'system' ? [SYSTEM_FONT_SANS, SYSTEM_FONT_MONO] : [DEFAULT_FONT_SANS, DEFAULT_FONT_MONO];
  return { sans: uiFont ? `"${uiFont}", ${sans}` : sans, mono: monoFont ? `"${monoFont}", ${mono}` : mono };
}

export function normalizeFontName(value: unknown): string {
  if (typeof value !== 'string') return '';
  const name = value.trim();
  return /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u.test(name) ? name : '';
}
