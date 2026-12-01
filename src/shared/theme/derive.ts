import { contrast, inGamut, labToLch, labToRgb, lchToLab, luminance, mix, parseHex, quantize, rgbToLab, toHex, type RGB } from './color';
import { baseTokens, type BaseToken, type CssToken, type Mode, type Token } from './tokens';

export type Palette = Record<CssToken, string>;
const ON_COLORS = { 'on-accent': 'accent', 'on-action': 'action', 'on-danger': 'danger' } as const;
type DerivedToken = Exclude<CssToken, keyof typeof ON_COLORS | 'rail-field' | 'shadow' | 'backdrop'>;
type ContrastRule = readonly [fg: DerivedToken, bg: DerivedToken, minimum: number];
type TweakValue = string | { copy: CssToken };
export type PaletteTweaks = Partial<Record<CssToken, TweakValue>>;

const WHITE: RGB = [1, 1, 1], BLACK: RGB = [0, 0, 0];
const rgb = (hex: string) => parseHex(hex)!.rgb;

const MIX = [
  ['rail-hover', 'rail', 'text', .040, .055],
  ['rail-selected', 'rail', 'text', .080, .108],
  ['rail-line', 'rail', 'text', .126, .159],
  ['rail-secondary', 'rail', 'text', .756, .834],
  ['rail-muted', 'rail', 'text', .580, .608],
  ['rail-raised', 'surface', '#fff', .335, .036],
  ['rail-edge', 'rail', 'text', .075, .084],
  ['rail-split', 'surface', 'accent', .099, .145],
  ['rail-split-hover', 'surface', 'accent', .151, .211],
  ['rail-split-line', 'surface', 'accent', .268, .350],
  ['rail-split-faint', 'surface', 'accent', .070, .087],
  ['surface-raised', 'surface', '#fff', .770, .040],
  ['surface-muted', 'rail', 'text', .009, .112],
  ['surface-sunken', 'rail', '#fff', .104, 0],
  ['bubble', 'rail', 'text', .030, .141],
  ['keycap', 'rail', 'text', .053, .163],
  ['line', 'rail', 'text', .067, .158],
  ['line-strong', 'rail', 'text', .157, .245],
  ['secondary-text', 'rail', 'text', .756, .834],
  ['muted', 'rail', 'text', .610, .631],
  ['action-hover', 'action', 'text', .156, .177],
  ['tile', 'surface', '#fff', .145, .058],
  ['tile-line', 'rail', 'text', .087, .204],
  ['hover', 'rail', 'text', .013, .107],
  ['selected', 'rail', 'text', .057, .147],
  ['selection', 'surface', 'accent', .144, .313],
  ['scroll-thumb', 'rail', 'text', .161, .257],
  ['disabled-bg', 'rail', 'text', .044, .134],
  ['code-keyword', 'action', 'danger', .5, .5],
  ['code-string', 'live', 'text', .3, .3],
  ['code-number', 'signal', 'text', .35, .35],
  ['code-type', 'accent', 'danger', .45, .45],
  ['code-attr', 'live', 'accent', .5, .5],
  ['success', 'live', 'text', .314, .231],
  ['success-bg', 'surface', 'live', .069, .113],
  ['warning', 'signal', 'text', .480, .331],
  ['warning-bg', 'surface', 'signal', .053, .105],
  ['warning-line', 'surface', 'signal', .337, .334],
  ['danger-dot', 'danger', 'surface', .121, .130],
  ['danger-bg', 'surface', 'danger', .044, .085],
  ['danger-line', 'surface', 'danger', .235, .269],
  ['terminal', 'rail', '#fff', .727, .006],
  ['terminal-raised', 'rail', '#fff', .105, .050],
  ['terminal-hover', 'rail', 'text', .048, .130],
  ['terminal-line', 'rail', 'text', .084, .159],
  ['terminal-muted', 'rail', 'text', .636, .735],
  ['terminal-error', 'surface', 'danger', .044, .104],
  ['terminal-danger', 'danger', '#fff', 0, .209],
  ['context-warn', 'signal', 'danger', .4, .4],
] as const satisfies readonly (readonly [DerivedToken, DerivedToken, DerivedToken | '#fff', number, number])[];

const COPY = [
  ['rail-text', 'text'], ['rail-ice', 'accent'], ['tile-ink', 'text'],
  ['code-title', 'accent'], ['code-comment', 'muted'], ['terminal-text', 'text'], ['unread-dot', 'accent'],
] as const;

const mixes = new Map<DerivedToken, typeof MIX[number]>(MIX.map(step => [step[0], step]));
const copies = new Map<DerivedToken, DerivedToken>(COPY);

const BASE_RULES: readonly ContrastRule[] = [
  ['text', 'surface', 7], ['text', 'rail', 7], ['accent', 'surface', 4.5], ['accent', 'rail', 4.5],
  ['danger', 'surface', 4.5], ['live', 'surface', 3], ['signal', 'surface', 3],
];
const codeTokens = ['code-keyword', 'code-string', 'code-number', 'code-comment', 'code-title', 'code-type', 'code-attr'] as const;
const DERIVED_RULES: readonly ContrastRule[] = [
  ['secondary-text', 'surface', 4.5], ['muted', 'surface', 4.5], ['muted', 'surface-raised', 4.5], ['muted', 'surface-sunken', 4.5],
  ['rail-secondary', 'rail', 4.5], ['rail-muted', 'rail', 4.5], ['danger', 'danger-bg', 4.5],
  ['warning', 'warning-bg', 4.5], ['success', 'success-bg', 4.5],
  ...codeTokens.flatMap<ContrastRule>(token => [[token, 'surface', 4.5], [token, 'surface-sunken', 4.5]]),
  ['terminal-text', 'terminal', 7], ['terminal-muted', 'terminal', 4.5], ['terminal-danger', 'terminal-error', 4.5],
  ['danger-dot', 'surface', 3],
];
function enforce(fg: RGB, bg: RGB, minimum: number): RGB {
  if (contrast(fg, bg) >= minimum) return fg;
  const darker = luminance(bg) >= .18;
  let [L, C, h] = labToLch(rgbToLab(fg));
  while (true) {
    L = darker ? Math.max(0, L - .005) : Math.min(1, L + .005);
    let c = C;
    while (c > 0 && !inGamut(lchToLab([L, c, h]))) c = Math.max(0, c - .002);
    const candidate = quantize(labToRgb(lchToLab([L, c, h])));
    if (contrast(candidate, bg) >= minimum) return candidate;
    if (L === 0 || L === 1) return darker ? BLACK : WHITE;
  }
}

export function derivePalette(
  bases: Record<BaseToken, string>, mode: Mode, overrides: Partial<Record<Token, string>>, tweaks: PaletteTweaks,
  readMode: (mode: Mode, token: CssToken) => string,
): (token: CssToken) => string {
  const explicit = new Set([...Object.keys(overrides), ...Object.keys(tweaks)]);
  const colors: Partial<Record<DerivedToken, RGB>> = {};
  for (const token of baseTokens) colors[token] = quantize(rgb(bases[token]));
  for (const [fg, bg, min] of BASE_RULES) {
    if (!explicit.has(fg)) colors[fg] = enforce(colors[fg]!, colors[bg]!, min);
  }

  const tweakColor = (tweak: TweakValue): string => typeof tweak === 'string'
    ? tweak : overrides[tweak.copy] ?? color(tweak.copy);

  // Default mixes and copies use the base-corrected colors. An active tweak replaces
  // the value at that step and can read its copy source after all contrast corrections.
  function raw(token: DerivedToken): RGB {
    const cached = colors[token];
    if (cached !== undefined) return cached;
    const tweak = tweaks[token];
    if (tweak !== undefined) return colors[token] = rgb(tweakColor(tweak));
    const step = mixes.get(token);
    if (!step) return colors[token] = raw(copies.get(token)!);
    const [, a, b, light, dark] = step;
    return colors[token] = mix(raw(a), b === '#fff' ? WHITE : raw(b), mode === 'light' ? light : dark);
  }

  function color(token: CssToken): string {
    const tweak = tweaks[token];
    if (tweak !== undefined) return tweakColor(tweak);
    if (token === 'rail-field') return mode === 'light' ? color('surface-raised') + 'b3' : '#00000033';
    if (token === 'shadow') return readMode('light', 'text');
    if (token === 'backdrop') return readMode('light', 'text') + '57';
    if (token === 'on-accent' || token === 'on-action' || token === 'on-danger') {
      return higherContrast(readMode('light', 'surface-raised'), readMode('dark', 'rail'), color(ON_COLORS[token]));
    }
    let value = raw(token);
    if (!explicit.has(token)) {
      for (const [fg, bg, min] of DERIVED_RULES) {
        if (fg === token) value = enforce(value, raw(bg), min);
      }
    }
    return toHex(value);
  }

  return color;
}

export function higherContrast(a: string, b: string, background: string): string {
  const bg = rgb(background);
  return contrast(rgb(a), bg) >= contrast(rgb(b), bg) ? a : b;
}

export function contrastWarnings(palette: Palette) {
  return [...BASE_RULES, ...DERIVED_RULES].flatMap(([fg, bg, min]) => {
    const ratio = contrast(rgb(palette[fg]), rgb(palette[bg]));
    return ratio < min ? [{ fg, bg, ratio, min }] : [];
  });
}
