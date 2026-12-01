import { normalizeFontName } from '../../shared/theme/fonts';

export function fontAvailable(name: string): boolean {
  const font = normalizeFontName(name);
  if (!font) return false;
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return false;
  const sample = 'mmmmmmmmmmlli 永和 WWW 0O';
  return ['monospace', 'serif'].some(fallback => {
    context.font = '72px ' + fallback;
    const baseline = context.measureText(sample).width;
    context.font = '72px "' + font + '", ' + fallback;
    return Math.abs(context.measureText(sample).width - baseline) > .5;
  });
}
