import type { MessageKey } from '../i18n';
import type { Palette } from './derive';
import { baseTokens, type BaseToken, type CssToken, type Mode } from './tokens';

export const presetIds = ['paper', 'classic', 'bamboo', 'lagoon'] as const;
export type PresetId = typeof presetIds[number];
export const isPreset = (id: unknown): id is PresetId => presetIds.some(preset => preset === id);
export const presetLabel = (id: PresetId): MessageKey => `theme.${id}`;
export const isCustomThemeId = (id: unknown): id is string => typeof id === 'string' && /^custom-[0-9a-f]{8}$/.test(id);
export const PAPER_CAPTIONS = {
  light: { caption: '#f7f7f8', symbol: '#202124' },
  dark: { caption: '#191a1c', symbol: '#f2f2f3' },
} as const;

// Paper mirrors styles.css, including its tuned colors and legacy alpha values.
const PAPER = {
  'surface': ['#f8f4ec', '#22201c'],
  'rail': ['#f1ebdf', '#1c1916'],
  'text': ['#2a2622', '#ede6da'],
  'accent': ['#345cad', '#9db8f0'],
  'action': ['#b65a38', '#e28a62'],
  'live': ['#2b9a63', '#5cc98f'],
  'signal': ['#cf8a0c', '#e8aa3c'],
  'danger': ['#b13a30', '#ff9f92'],
  'rail-hover': ['#e9e2d4', '#26221e'],
  'rail-selected': ['#e2d9c8', '#302b25'],
  'rail-line': ['#d8cfbe', '#3a342d'],
  'rail-text': ['#2a2622', '#ede6da'],
  'rail-secondary': ['#575047', '#c9bfb0'],
  'rail-muted': ['#7a7164', '#978d7f'],
  'rail-ice': ['#345cad', '#9db8f0'],
  'rail-field': ['#fffdf8b3', '#00000033'],
  'rail-raised': ['#fbf8f1', '#2a2621'],
  'rail-edge': ['#e3dacb', '#2b2723'],
  'rail-split': ['#dfe7f6', '#26314a'],
  'rail-split-hover': ['#d4dff3', '#2d3a57'],
  'rail-split-line': ['#bccdeb', '#3c4e73'],
  'rail-split-faint': ['#e6ebf4', '#212a3c'],
  'surface-raised': ['#fffdf8', '#2a2723'],
  'surface-muted': ['#efe9de', '#302c27'],
  'surface-sunken': ['#f2ede3', '#1b1916'],
  'bubble': ['#ece4d5', '#36312a'],
  'keycap': ['#e7dfd0', '#3a352e'],
  'line': ['#e4dccd', '#39342d'],
  'line-strong': ['#d2c8b6', '#4a443b'],
  'secondary-text': ['#575047', '#c9bfb0'],
  'muted': ['#746b5f', '#9c9284'],
  'hover': ['#efe8db', '#2f2b26'],
  'selected': ['#e7dece', '#37322b'],
  'selection': ['#d6e0f4', '#3d4a63'],
  'scroll-thumb': ['#d2c7b4', '#4d463d'],
  'disabled-bg': ['#e8e1d4', '#34302a'],
  'tile': ['#fbf6ec', '#2f2a24'],
  'tile-line': ['#e2d7c4', '#433c33'],
  'tile-ink': ['#2a2622', '#ede6da'],
  'on-accent': ['#ffffff', '#1c1916'],
  'action-hover': ['#a24d2e', '#eb9a74'],
  'on-action': ['#fffaf3', '#24190f'],
  'on-danger': ['#ffffff', '#ffffff'],
  'unread-dot': ['#3d6fd8', '#7aa5f5'],
  'success': ['#23744c', '#7fd3a3'],
  'success-bg': ['#e5f1e6', '#22322a'],
  'warning': ['#7d5505', '#f0c46c'],
  'warning-bg': ['#fbf1d9', '#352c1b'],
  'warning-line': ['#ead5a3', '#5c4b28'],
  'danger-dot': ['#cb4a3e', '#f07d6f'],
  'danger-bg': ['#f9ebe6', '#3a2421'],
  'danger-line': ['#ebc9bf', '#5e3a33'],
  'context-warn': ['#e2741f', '#f29a52'],
  'code-keyword': ['#a3412a', '#ee9a74'],
  'code-string': ['#4a7324', '#a9cf7f'],
  'code-number': ['#8a5300', '#e3b25e'],
  'code-comment': ['#6b6256', '#a39888'],
  'code-title': ['#2f56a6', '#9db8f0'],
  'code-type': ['#7a3f9e', '#c9a6e8'],
  'code-attr': ['#266f6b', '#7cc7c2'],
  'terminal': ['#fdfaf3', '#1d1a17'],
  'terminal-raised': ['#f3ede2', '#26221e'],
  'terminal-hover': ['#e8e0d1', '#342f29'],
  'terminal-line': ['#e1d8c7', '#3a342d'],
  'terminal-text': ['#2a2622', '#efe8dc'],
  'terminal-muted': ['#6f665a', '#b3a998'],
  'terminal-error': ['#f9ebe6', '#3e2622'],
  'terminal-danger': ['#b13a30', '#ffb4a8'],
  'shadow': ['#3c2c16', '#3c2c16'],
  'backdrop': ['#2c221657', '#2c221657'],
} satisfies Record<CssToken, [light: string, dark: string]>;

export function paperPalette(mode: Mode): Palette {
  return Object.fromEntries(Object.entries(PAPER).map(([token, pair]) => [token, pair[mode === 'light' ? 0 : 1]])) as Palette;
}

// The arrays are in baseTokens order.
type BaseColors = readonly [string, string, string, string, string, string, string, string];
const BASES = {
  classic: {
    light: ['#ffffff', '#f7f7f8', '#0d0d0d', '#2563eb', '#0d0d0d', '#16a34a', '#c27c0e', '#d93025'],
    dark: ['#212121', '#171717', '#ececec', '#7cacf8', '#ececec', '#4ade80', '#f0b54a', '#f87171'],
  },
  bamboo: {
    light: ['#f4f7f2', '#e8eee5', '#1e2a22', '#2b6f8c', '#3f7d52', '#2b9a63', '#b98410', '#b8432f'],
    dark: ['#1a201c', '#141915', '#e2ebe3', '#86c2db', '#8fcf9f', '#63d29a', '#e6b445', '#f08a7a'],
  },
  lagoon: {
    light: ['#f1f8f9', '#e3f0f2', '#122427', '#0e7490', '#0f766e', '#15803d', '#b7791f', '#c0392b'],
    dark: ['#122023', '#0d181a', '#dceeef', '#5fd0e3', '#4fd1c5', '#4ade80', '#f2c25a', '#f88a80'],
  },
} satisfies Record<Exclude<PresetId, 'paper'>, Record<Mode, BaseColors>>;

export function presetBases(id: PresetId, mode: Mode): Record<BaseToken, string> {
  return Object.fromEntries(baseTokens.map((token, i) => [
    token, id === 'paper' ? PAPER[token][mode === 'light' ? 0 : 1] : BASES[id][mode][i],
  ])) as Record<BaseToken, string>;
}
