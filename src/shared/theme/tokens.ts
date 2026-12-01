import type { MessageKey } from '../i18n';

export const tokenGroups = {
  base: ['surface', 'rail', 'text', 'accent', 'action', 'live', 'signal', 'danger'],
  rail: ['rail-hover', 'rail-selected', 'rail-line', 'rail-text', 'rail-secondary', 'rail-muted', 'rail-ice', 'rail-field', 'rail-raised', 'rail-edge', 'rail-split', 'rail-split-hover', 'rail-split-line', 'rail-split-faint'],
  page: ['surface-raised', 'surface-muted', 'surface-sunken', 'bubble', 'keycap', 'line', 'line-strong', 'secondary-text', 'muted', 'hover', 'selected', 'selection', 'scroll-thumb', 'disabled-bg', 'tile', 'tile-line', 'tile-ink'],
  actions: ['on-accent', 'action-hover', 'on-action', 'on-danger', 'unread-dot'],
  status: ['success', 'success-bg', 'warning', 'warning-bg', 'warning-line', 'danger-dot', 'danger-bg', 'danger-line', 'context-warn'],
  code: ['code-keyword', 'code-string', 'code-number', 'code-comment', 'code-title', 'code-type', 'code-attr'],
  terminal: ['terminal', 'terminal-raised', 'terminal-hover', 'terminal-line', 'terminal-text', 'terminal-muted', 'terminal-error', 'terminal-danger', 'ansi-0', 'ansi-1', 'ansi-2', 'ansi-3', 'ansi-4', 'ansi-5', 'ansi-6', 'ansi-7', 'ansi-8', 'ansi-9', 'ansi-10', 'ansi-11', 'ansi-12', 'ansi-13', 'ansi-14', 'ansi-15'],
  effects: ['shadow', 'backdrop'],
} as const;

export type TokenGroup = keyof typeof tokenGroups;
export type Token = typeof tokenGroups[TokenGroup][number];
export type BaseToken = typeof tokenGroups.base[number];
export type AnsiToken = Extract<Token, `ansi-${number}`>;
export type CssToken = Exclude<Token, AnsiToken>;
export const tokens: readonly Token[] = Object.values(tokenGroups).flat();
export const baseTokens = tokenGroups.base;
export const modes = ['light', 'dark'] as const;
export type Mode = typeof modes[number];

const tokenSet = new Set<string>(tokens);
export const isToken = (value: string): value is Token => tokenSet.has(value);
export const isAnsi = (token: Token): token is AnsiToken => token.startsWith('ansi-');
export const allowsAlpha = (token: Token) => token === 'rail-field' || token === 'backdrop';

type Underscored<T extends string> = T extends `${infer Head}-${infer Rest}` ? `${Head}_${Underscored<Rest>}` : T;
export const tokenLabel = (token: Token) => `theme.token_${token.replaceAll('-', '_')}` as `theme.token_${Underscored<Token>}`;
export const groupLabel = (group: TokenGroup): MessageKey => `theme.group_${group}`;

const pageAliases = new Set<Token>(['surface', 'surface-raised', 'surface-muted', 'line', 'text', 'secondary-text', 'muted', 'hover', 'selected']);
export const cssProperty = (token: CssToken) => pageAliases.has(token) ? `--page-${token}` : `--${token}`;
