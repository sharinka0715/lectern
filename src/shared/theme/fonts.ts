/** The computer's own fonts: Settings › Appearance › Fonts › System fonts, and what Lectern's fonts fall back to. */
export const SYSTEM_FONT_SANS = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB",\n    "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
export const SYSTEM_FONT_MONO = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';
/** Lectern's own fonts (renderer/fonts/fonts.css, packaged with the app): Inter for Latin, HarmonyOS Sans SC for Chinese,
 * JetBrains Mono for code, so the interface looks the same on every platform. The default, and the stylesheet's. */
export const DEFAULT_FONT_SANS = '"Lectern Sans", "Lectern Sans SC", ' + SYSTEM_FONT_SANS;
export const DEFAULT_FONT_MONO = '"Lectern Mono", "Lectern Sans SC", ' + SYSTEM_FONT_MONO;

/** Settings › Appearance › Fonts: Default (Lectern's), System, or Custom (an installed family for the interface and one for
 * code, each slot left empty taking the default's). */
export type FontSource = 'lectern' | 'system' | 'custom';
export const fontSources: readonly FontSource[] = ['lectern', 'system', 'custom'];
export const normalizeFontSource = (value: unknown): FontSource => value === 'system' || value === 'custom' ? value : 'lectern';
export const fontSlots = ['customUiFont', 'customMonoFont'] as const;
export type FontSlot = typeof fontSlots[number];
/** The custom families are kept while another choice is made, for switching back; they count only under Custom. */
export type FontChoice = { fontSource: FontSource } & Record<FontSlot, string>;

/** The --font-sans and --font-mono stacks. A custom family goes before Lectern's, which draw what it lacks. */
export function fontStacks({ fontSource, customUiFont, customMonoFont }: FontChoice) {
  if (fontSource === 'system') return { sans: SYSTEM_FONT_SANS, mono: SYSTEM_FONT_MONO };
  const [sans, mono] = fontSource === 'custom' ? [customUiFont, customMonoFont] : ['', ''];
  return { sans: sans ? `"${sans}", ${DEFAULT_FONT_SANS}` : DEFAULT_FONT_SANS, mono: mono ? `"${mono}", ${DEFAULT_FONT_MONO}` : DEFAULT_FONT_MONO };
}

/** The terminal never draws in Lectern's fonts: the custom monospace family under Custom, otherwise its own stack. */
export const terminalFontName = ({ fontSource, customMonoFont }: FontChoice) => fontSource === 'custom' ? customMonoFont : '';

/** A family name Settings keeps and quotes in CSS (no quote, backslash or control character). */
export function normalizeFontName(value: unknown): string {
  if (typeof value !== 'string') return '';
  const name = value.trim();
  return /^[\p{L}\p{N}][^\p{C}"\\]{0,99}$/u.test(name) ? name : '';
}

/** The saved choice. Before 0.4.0 the fonts were typed names (uiFont, monoFont) that went before Lectern's or the system's set:
 * a typed name makes the choice Custom, which the check at start (checkedFontChoice) keeps only for installed families. */
export function fontChoiceOf(saved: Record<string, unknown>): FontChoice {
  const fontSource = normalizeFontSource(saved.fontSource);
  if (fontSource === 'custom' || fontSlots.some(slot => slot in saved))
    return { fontSource, customUiFont: normalizeFontName(saved.customUiFont), customMonoFont: normalizeFontName(saved.customMonoFont) };
  const customUiFont = normalizeFontName(saved.uiFont), customMonoFont = normalizeFontName(saved.monoFont);
  return { fontSource: customUiFont || customMonoFont ? 'custom' : fontSource, customUiFont, customMonoFont };
}

export interface MissingFont { slot: FontSlot; name: string }

/** The choice against the families installed now. A custom family that is gone (or a typed name that never was one) is dropped
 * and its slot takes the default; Custom with neither left becomes Default. Names take the installed spelling (CSS matches
 * them case-insensitively). `missing` lists the dropped ones Custom was using, for Settings to say so. */
export function checkedFontChoice(choice: FontChoice, installed: Iterable<string>): { choice: FontChoice; missing: MissingFont[] } {
  const families = new Map(Array.from(installed, family => [family.toLowerCase(), family]));
  const { fontSource, customUiFont, customMonoFont } = choice, missing: MissingFont[] = [];
  const checked: FontChoice = { fontSource, customUiFont, customMonoFont };
  for (const slot of fontSlots) {
    const name = choice[slot];
    if (!name) continue;
    checked[slot] = families.get(name.toLowerCase()) ?? '';
    if (!checked[slot] && choice.fontSource === 'custom') missing.push({ slot, name });
  }
  if (missing.length && !checked.customUiFont && !checked.customMonoFont) checked.fontSource = 'lectern';
  return { choice: checked, missing };
}
