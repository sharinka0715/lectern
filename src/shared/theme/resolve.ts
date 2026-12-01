import { parseHex, toHex } from './color';
import { derivePalette, higherContrast, ON_COLORS, type Palette } from './derive';
import { paperPalette, presetBases, type PresetId } from './presets';
import { allowsAlpha, baseTokens, cssProperty, isAnsi, modes, tokens, type AnsiToken, type Mode, type Token } from './tokens';

export type Overrides = Partial<Record<Token, string>>;
export type ThemeDefinition = { base: PresetId } & Record<Mode, Overrides>;
export type ResolvedTheme = Record<Mode, Palette & Partial<Record<AnsiToken, string>>>;

export const presetDefinition = (base: PresetId): ThemeDefinition => ({ base, light: {}, dark: {} });

export function resolveTheme(theme: ThemeDefinition): ResolvedTheme {
  const derive = (mode: Mode) => theme.base !== 'paper' || baseTokens.some(token => Object.hasOwn(theme[mode], token));
  const resolveMode = (mode: Mode) => {
    if (!derive(mode)) return paperPalette(mode);
    const base = presetBases(theme.base, mode), overrides = theme[mode];
    for (const token of baseTokens) {
      if (overrides[token] !== undefined) base[token] = overrides[token];
    }
    return derivePalette(base, mode, new Set(tokens.filter(token => Object.hasOwn(overrides, token))));
  };
  const light = resolveMode('light'), dark = resolveMode('dark');
  const resolved = { light, dark };
  const result = (mode: Mode) => {
    const palette = resolved[mode];
    const overrides = theme[mode];
    if (!derive(mode)) return { ...palette, ...overrides } as ResolvedTheme[Mode];
    const on = Object.fromEntries(ON_COLORS.map(([token, bg]) => [
      token, higherContrast(light['surface-raised'], dark.rail, palette[bg]),
    ]));
    return {
      ...palette, ...on,
      'rail-field': mode === 'light' ? light['surface-raised'] + 'b3' : '#00000033',
      shadow: light.text,
      backdrop: light.text + '57',
      ...overrides,
    } as ResolvedTheme[Mode];
  };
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
