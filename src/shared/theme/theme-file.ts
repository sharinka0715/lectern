import type { MessageKey, MessageParams } from '../i18n';
import { normalizeColor } from './color';
import { isPreset } from './presets';
import type { Overrides, ThemeDefinition } from './resolve';
import { allowsAlpha, isToken, modes } from './tokens';

export const maxThemeFileBytes = 65536;
const controls = /\p{Cc}/u;

export type NamedTheme = ThemeDefinition & { name: string };
export type ThemeIssue = { key: MessageKey; params?: MessageParams };
type ParsedTheme = { ok: true; theme: NamedTheme; warnings: ThemeIssue[] } | { ok: false; errors: ThemeIssue[] };

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
function displayValue(value: unknown): string {
  let text: string;
  try { text = typeof value === 'string' ? value : (JSON.stringify(value) ?? ''); }
  catch { text = Object.prototype.toString.call(value); }
  return Array.from(text).slice(0, 40).join('');
}

export function normalizeThemeName(value: unknown): string | undefined {
  if (typeof value !== 'string' || controls.test(value)) return undefined;
  const name = value.trim();
  return name && Array.from(name).length <= 40 ? name : undefined;
}

export function parseThemeFile(text: string): ParsedTheme {
  if (new TextEncoder().encode(text).length > maxThemeFileBytes) return { ok: false, errors: [{ key: 'theme.errorTooLarge' }] };
  let value: unknown;
  try { value = JSON.parse(text); } catch { return { ok: false, errors: [{ key: 'theme.errorNotJson' }] }; }
  return validateThemeFile(value);
}

export function validateThemeFile(value: unknown): ParsedTheme {
  if (!object(value)) return { ok: false, errors: [{ key: 'theme.errorNotJson' }] };
  if (value.lecternTheme !== 1) return { ok: false, errors: [{ key: 'theme.errorVersion' }] };
  const name = normalizeThemeName(value.name);
  if (!name) return { ok: false, errors: [{ key: 'theme.errorName' }] };
  const base = value.base === 'lagoon' ? 'sky' : value.base;
  if (!isPreset(base)) return { ok: false, errors: [{ key: 'theme.errorBase', params: { base: displayValue(base) } }] };
  const errors: ThemeIssue[] = [], warnings: ThemeIssue[] = [];
  const theme: NamedTheme = { name, base, light: {}, dark: {} };
  for (const mode of modes) {
    const overrides = value[mode];
    if (overrides === undefined) continue;
    if (!object(overrides)) {
      errors.push({ key: 'theme.errorNotJson' });
      continue;
    }
    for (const [token, input] of Object.entries(overrides)) {
      if (!isToken(token)) {
        warnings.push({ key: 'theme.warnUnknownToken', params: { token } });
        continue;
      }
      const color = typeof input === 'string' ? normalizeColor(input, allowsAlpha(token)) : undefined;
      if (color) theme[mode][token] = color;
      else errors.push({ key: 'theme.errorColor', params: { mode, token, value: displayValue(input) } });
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, theme, warnings };
}

export function serializeThemeFile({ name, base, light, dark }: NamedTheme): string {
  const sorted = (overrides: Overrides) => Object.fromEntries(Object.keys(overrides).sort()
    .filter(isToken).map(token => [token, overrides[token]]));
  return JSON.stringify({ lecternTheme: 1, name, base, light: sorted(light), dark: sorted(dark) }, null, 2) + '\n';
}

export function themeFilename(name: string): string {
  return name.replace(/[/\\:*?"<>|\p{Cc}]/gu, '-') + '.lectern-theme.json';
}
