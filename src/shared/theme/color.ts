export type RGB = readonly [number, number, number];
export type OKLab = readonly [number, number, number];
/** L, C, and hue in radians. */
export type OKLCH = readonly [number, number, number];

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const linear = (x: number) => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
const srgb = (x: number) => x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055;
const byte = (x: number) => Math.round(clamp(x) * 255);

export function parseHex(value: string, alpha = false): { rgb: RGB; alpha?: number } | undefined {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value.trim());
  if (!match || (match[1].length === 8 && !alpha)) return undefined;
  const digits = match[1].length === 3 ? [...match[1]].map(c => c + c).join('') : match[1];
  const channel = (i: number) => parseInt(digits.slice(i, i + 2), 16) / 255;
  const rgb: RGB = [channel(0), channel(2), channel(4)];
  return digits.length === 8 ? { rgb, alpha: channel(6) } : { rgb };
}

export function toHex(rgb: RGB, alpha?: number): string {
  const channels = alpha === undefined ? rgb : [...rgb, alpha];
  return '#' + channels.map(x => byte(x).toString(16).padStart(2, '0')).join('');
}

export function rgbToLab([red, green, blue]: RGB): OKLab {
  const r = linear(red), g = linear(green), b = linear(blue);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}

function labToLinear([L, a, b]: OKLab): RGB {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

export function labToRgb(lab: OKLab): RGB {
  const [r, g, b] = labToLinear(lab);
  return [clamp(srgb(clamp(r))), clamp(srgb(clamp(g))), clamp(srgb(clamp(b)))];
}

export const labToLch = ([L, a, b]: OKLab): OKLCH => [L, Math.hypot(a, b), Math.atan2(b, a)];
export const lchToLab = ([L, C, h]: OKLCH): OKLab => [L, C * Math.cos(h), C * Math.sin(h)];
export const inGamut = (lab: OKLab) => labToLinear(lab).every(c => c >= -1e-6 && c <= 1 + 1e-6);
export const quantize = ([r, g, b]: RGB): RGB => [byte(r) / 255, byte(g) / 255, byte(b) / 255];

/** Mixes in OKLab, clipping and quantizing at the end of the step. */
export function mix(a: RGB, b: RGB, t: number): RGB {
  const [l1, a1, b1] = rgbToLab(a), [l2, a2, b2] = rgbToLab(b);
  return quantize(labToRgb([l1 * (1 - t) + l2 * t, a1 * (1 - t) + a2 * t, b1 * (1 - t) + b2 * t]));
}

export const luminance = ([r, g, b]: RGB) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
export function contrast(a: RGB, b: RGB): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const integer = /^[+-]?\d+$/;
const decimal = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
const numeric = (s: string) => decimal.test(s) ? Number(s) : NaN;
const percent = (s: string) => s.endsWith('%') ? numeric(s.slice(0, -1)) / 100 : NaN;
const inUnitRange = (n: number) => n >= 0 && n <= 1;
const degrees = (h: number) => ((h % 360) + 360) % 360;

function hslToRgb(h: number, s: number, l: number): RGB {
  const chroma = (1 - Math.abs(2 * l - 1)) * s;
  const sector = degrees(h) / 60;
  const between = chroma * (1 - Math.abs(sector % 2 - 1));
  const [r, g, b] = [
    [chroma, between, 0], [between, chroma, 0], [0, chroma, between],
    [0, between, chroma], [between, 0, chroma], [chroma, 0, between],
  ][Math.floor(sector)];
  const margin = l - chroma / 2;
  return [r + margin, g + margin, b + margin];
}

/** Accepts only theme-file color syntax and returns canonical hex. */
export function normalizeColor(value: string, alpha = false): string | undefined {
  const hex = parseHex(value, alpha);
  if (hex) return toHex(hex.rgb, hex.alpha);
  const match = /^(rgb|hsl|oklch)\(([^()]*)\)$/i.exec(value.trim());
  if (!match) return undefined;
  const kind = match[1].toLowerCase(), body = match[2].trim();
  if (kind === 'oklch' && body.includes(',')) return undefined;
  const parts = body.includes(',') ? body.split(',').map(part => part.trim()) : body.split(/\s+/);
  if (parts.length !== 3) return undefined;
  const [a, b, c] = parts;
  if (kind === 'rgb') {
    const [r, g, blue] = parts.map(part => integer.test(part) ? Number(part) / 255 : NaN);
    return [r, g, blue].every(inUnitRange) ? toHex([r, g, blue]) : undefined;
  }
  if (kind === 'hsl') {
    const h = numeric(a), s = percent(b), l = percent(c);
    return Number.isFinite(h) && inUnitRange(s) && inUnitRange(l) ? toHex(hslToRgb(h, s, l)) : undefined;
  }
  const L = a.endsWith('%') ? percent(a) : numeric(a), C = numeric(b), h = numeric(c);
  if (!inUnitRange(L) || !Number.isFinite(C) || C < 0 || !Number.isFinite(h)) return undefined;
  const rgb = labToRgb(lchToLab([L, C, degrees(h) * Math.PI / 180]));
  return rgb.every(Number.isFinite) ? toHex(rgb) : undefined;
}
