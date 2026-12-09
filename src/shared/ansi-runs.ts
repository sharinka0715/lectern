import { terminalText } from './task-output';

/** A colour family of the theme's code colours: what a terminal colour is shown as. */
export type Tone = 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan';
/** A piece of printed text with the look its SGR codes gave it (lines joined with \n in the text). */
export interface AnsiRun { text: string; tone?: Tone; bold?: true; dim?: true; italic?: true; underline?: true }

const basicTones: Record<string, Tone> = { 1: 'red', 2: 'green', 3: 'yellow', 4: 'blue', 5: 'magenta', 6: 'cyan' };
/** A colour family for an SGR foreground (named, 256-colour or RGB); none for greys, black and white. */
export function sgrTone(fg: string): Tone | undefined {
  const parts = fg.split(';').map(Number);
  let rgb: number[] | undefined;
  if (parts[0] === 38 && parts[1] === 5) {
    const n = parts[2];
    if (n < 16) return basicTones[n % 8];
    if (n >= 232) return;
    rgb = [Math.floor((n - 16) / 36), Math.floor((n - 16) / 6) % 6, (n - 16) % 6].map(v => v * 51);
  } else if (parts[0] === 38 && parts[1] === 2) rgb = parts.slice(2, 5);
  else return basicTones[parts[0] % 10];
  const [r, g, b] = rgb, max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max - min < 48) return;
  const hue = (max === r ? (g - b) / (max - min) : max === g ? 2 + (b - r) / (max - min) : 4 + (r - g) / (max - min)) * 60;
  const h = (hue + 360) % 360;
  return h < 20 || h >= 330 ? 'red' : h < 70 ? 'yellow' : h < 160 ? 'green' : h < 200 ? 'cyan' : h < 260 ? 'blue' : 'magenta';
}

type Look = Omit<AnsiRun, 'text'> & { fg?: string };
function applySgr(look: Look, params: string): Look {
  let next: Look = { ...look };
  const codes = params === '' ? ['0'] : params.split(/[;:]/);
  for (let i = 0; i < codes.length; i++) {
    const code = Number(codes[i] || '0');
    if (code === 38 || code === 48) {
      const size = codes[i + 1] === '5' ? 2 : codes[i + 1] === '2' ? 4 : 0;
      if (code === 38) next.fg = codes.slice(i, i + 1 + size).join(';');
      i += size;
    } else if (code === 0) next = {};
    else if (code === 1) next.bold = true;
    else if (code === 2) next.dim = true;
    else if (code === 3) next.italic = true;
    else if (code === 4) next.underline = true;
    else if (code === 22) { delete next.bold; delete next.dim; }
    else if (code === 23) delete next.italic;
    else if (code === 24) delete next.underline;
    else if (code >= 30 && code <= 37 || code >= 90 && code <= 97) next.fg = String(code);
    else if (code === 39) delete next.fg;
  }
  return next;
}

/** A line as a terminal leaves it: a carriage return redraws it (a progress bar), a backspace takes a character back.
 * With colours in it, the last thing drawn after a carriage return stands. */
function drawnLine(line: string): string {
  if (!line.includes('\r') && !line.includes('\x08')) return line;
  if (!line.includes('\x1b')) return terminalText(line);
  return line.split('\r').filter(Boolean).at(-1)?.replace(/\x08/g, '') ?? '';
}

const escape = /\x1b(?:\](?:[^\x07\x1b]|\x1b(?!\\))*(?:\x07|\x1b\\)|\[([0-?]*)[ -/]*([@-~])|[()][0-2A-Z]|[@-Z\\-_])/gy;

/**
 * What a command printed (its record keeps the ANSI codes), as runs of text with their look: colours
 * as the theme's colour families, bold, dim, italic, underline; other escapes and control characters
 * dropped. A colour goes on across lines, as in a terminal.
 */
export function ansiRuns(raw: string): AnsiRun[] {
  const runs: AnsiRun[] = [];
  let look: Look = {};
  const push = (text: string) => {
    text = text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
    if (!text) return;
    const { fg, ...rest } = look, tone = fg ? sgrTone(fg) : undefined;
    const run: AnsiRun = { text, ...rest, ...(tone && { tone }) }, last = runs.at(-1);
    if (last && last.tone === run.tone && last.bold === run.bold && last.dim === run.dim && last.italic === run.italic && last.underline === run.underline) last.text += text;
    else runs.push(run);
  };
  raw.replace(/\r+\n/g, '\n').split('\n').forEach((source, index) => {
    if (index) push('\n');
    const line = drawnLine(source);
    let at = 0;
    for (let i = line.indexOf('\x1b'); i >= 0; i = line.indexOf('\x1b', at)) {
      push(line.slice(at, i));
      escape.lastIndex = i;
      const match = escape.exec(line);
      if (match?.[2] === 'm') look = applySgr(look, match[1]);
      at = match ? escape.lastIndex : i + 1;
    }
    push(line.slice(at));
  });
  return runs;
}

/** The same text without its looks (copying, searching). */
export const ansiPlain = (raw: string) => ansiRuns(raw).map(run => run.text).join('');
