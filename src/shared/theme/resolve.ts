import { parseHex, toHex } from './color';
import { derivePalette, type Palette, type PaletteTweaks } from './derive';
import { paperPalette, presetBases, TWEAKS, type PresetId } from './presets';
import { allowsAlpha, baseTokens, cssProperty, isAnsi, modes, tokens, type AnsiToken, type CssToken, type Mode, type Token } from './tokens';

export type Overrides = Partial<Record<Token, string>>;
export type ThemeDefinition = { base: PresetId } & Record<Mode, Overrides>;
export type ResolvedTheme = Record<Mode, Palette & Partial<Record<AnsiToken, string>>>;

export const presetDefinition = (base: PresetId): ThemeDefinition => ({ base, light: {}, dark: {} });

export function resolveTheme(theme: ThemeDefinition): ResolvedTheme {
  const resolveMode = (mode: Mode) => {
    const overrides = theme[mode];
    if (theme.base === 'paper' && !baseTokens.some(token => Object.hasOwn(overrides, token))) {
      const palette = paperPalette(mode);
      return (token: CssToken) => palette[token];
    }
    const base = presetBases(theme.base, mode);
    for (const token of baseTokens) {
      if (overrides[token] !== undefined) base[token] = overrides[token];
    }
    const tweaks: PaletteTweaks = {};
    if (theme.base !== 'paper') {
      for (const [token, tweak] of Object.entries(TWEAKS[theme.base] ?? {})) {
        if (Object.hasOwn(overrides, token) || tweak.deps.some(dep => Object.hasOwn(overrides, dep))) continue;
        const value = tweak.copy !== undefined ? { copy: tweak.copy } : tweak[mode];
        if (value !== undefined) tweaks[token as CssToken] = value;
      }
    }
    return derivePalette(base, mode, overrides, tweaks, (otherMode, token) => colors[otherMode](token));
  };
  const colors: Record<Mode, (token: CssToken) => string> = { light: resolveMode('light'), dark: resolveMode('dark') };
  const result = (mode: Mode): ResolvedTheme[Mode] => ({
    ...Object.fromEntries(tokens.filter(token => !isAnsi(token)).map(token => [token, colors[mode](token)])) as Palette,
    ...theme[mode],
  });
  return { light: result('light'), dark: result('dark') };
}

const paper = resolveTheme(presetDefinition('paper'));
export const isPaperTheme = (resolved: ResolvedTheme) => modes.every(mode => tokens.every(token => resolved[mode][token] === paper[mode][token]));

export function compileThemeCss(resolved: ResolvedTheme): string {
  if (isPaperTheme(resolved)) return '';
  const css = tokens.map(token => {
    if (isAnsi(token)) return '';
    const normalize = (value: string) => {
      const color = parseHex(value, allowsAlpha(token));
      if (!color) throw new Error(`Invalid resolved color: ${token}`);
      return toHex(color.rgb, color.alpha);
    };
    const light = normalize(resolved.light[token]);
    if (token === 'shadow') {
      const channels = parseHex(light)!.rgb.map(channel => Math.round(channel * 255));
      return `--shadow-rgb:${channels.join(' ')};`;
    }
    if (token === 'backdrop') return `--backdrop:${light};`;
    return `${cssProperty(token)}:light-dark(${light},${normalize(resolved.dark[token])});`;
  }).join('');
  return `:root{${css}}`;
}
