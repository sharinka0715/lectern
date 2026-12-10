import { useEffect, useState, useSyncExternalStore } from 'react';
import { checkedFontChoice, fontSlots, normalizeFontName, type MissingFont } from '../../shared/theme/fonts';
import { desktopState, setDesktop } from '../desktop-state';
import { reportDiagnostic } from '../diagnostics';

declare global {
  /** Chromium's Local Font Access API. The main process grants `local-fonts` to the main window's own page only. */
  interface Window { queryLocalFonts?(): Promise<{ family: string }[]> }
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
let families: Promise<string[] | null> | undefined;

/** Chromium lists the fonts only for a visible page. */
const visible = () => new Promise<void>(resolve => {
  if (document.visibilityState !== 'hidden') return resolve();
  const shown = () => {
    if (document.visibilityState === 'hidden') return;
    document.removeEventListener('visibilitychange', shown);
    resolve();
  };
  document.addEventListener('visibilitychange', shown);
});

/** The font families installed on this computer (one per family, however many faces), those whose names Settings can
 * keep, sorted; null when they can't be read (no API or no permission), which is asked again next time. */
export function installedFamilies(): Promise<string[] | null> {
  families ??= (async () => {
    if (!window.queryLocalFonts) throw new Error('queryLocalFonts is not available');
    await visible();
    // CSS matches family names in any case: one entry each.
    const names = new Map<string, string>();
    for (const { family } of await window.queryLocalFonts()) {
      if (normalizeFontName(family) === family && !names.has(family.toLowerCase())) names.set(family.toLowerCase(), family);
    }
    return [...names.values()].sort(collator.compare);
  })().catch(error => {
    reportDiagnostic({ kind: 'action', message: 'installed fonts unavailable', data: { error: error instanceof Error ? error.name : String(error) } });
    families = undefined;
    return null;
  });
  return families;
}

type Measure = Pick<CanvasRenderingContext2D, 'font' | 'measureText'>;
/** NaN when canvas refuses the font (it keeps the one before). */
const width = (context: Measure, font: string, text: string) => {
  context.font = '1px serif';
  context.font = font;
  return context.font === '1px serif' ? NaN : context.measureText(text).width;
};
const probe = 'mmmmmmmmmmlli 永和 WWW 0O', glyphs = [...'iIl1mMwW0._'];

/** What a family draws, measured on a canvas. Drawn: the probe text measures differently with it than with either fallback
 * (serif, monospace) alone; a family the engine can't draw with (no usable characters, or a name canvas can't select)
 * measures as each fallback and is left out of the pickers. Monospaced: every sample glyph has the same advance in it; the
 * fallback after it is proportional, so a family without these glyphs counts as proportional. */
export function fontTraits(context: Measure, family: string): { drawn: boolean; mono: boolean } {
  const drawn = ['serif', 'monospace'].some(fallback => {
    const alone = width(context, '40px ' + fallback, probe), own = width(context, `40px "${family}", ${fallback}`, probe);
    return Math.abs(own - alone) > .01;
  });
  if (!drawn) return { drawn, mono: false };
  context.font = `40px "${family}", serif`;
  const widths = glyphs.map(glyph => context.measureText(glyph).width);
  return { drawn, mono: widths.every(advance => Math.abs(advance - widths[0]) < .05) };
}

export interface InstalledFont { family: string; mono: boolean }
export type FontList = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; fonts: InstalledFont[] };
const traits = new Map<string, { drawn: boolean; mono: boolean }>();

/** The listed families the engine draws with, each marked monospaced or not (measured once per run). */
async function classified(names: string[]): Promise<InstalledFont[]> {
  const context = document.createElement('canvas').getContext('2d');
  let measured = 0;
  for (const family of names) {
    if (traits.has(family)) continue;
    traits.set(family, context ? fontTraits(context, family) : { drawn: true, mono: false });
    // Measuring loads each font: let Settings draw between batches.
    if (++measured % 32 === 0) await new Promise(resolve => setTimeout(resolve));
  }
  return names.filter(family => traits.get(family)!.drawn).map(family => ({ family, mono: traits.get(family)!.mono }));
}

export interface FontGroup { mono?: boolean; fonts: InstalledFont[] }

/** The families whose names contain the search (any case). The monospace picker lists the monospaced ones first, as a
 * group of their own, then the others. */
export function fontGroups(fonts: readonly InstalledFont[], query: string, monoFirst: boolean): FontGroup[] {
  const words = query.trim().toLowerCase();
  const found = words ? fonts.filter(font => font.family.toLowerCase().includes(words)) : [...fonts];
  const groups = monoFirst ? [{ mono: true, fonts: found.filter(font => font.mono) }, { mono: false, fonts: found.filter(font => !font.mono) }]
    : [{ fonts: found }];
  return groups.filter(group => group.fonts.length);
}

/** The installed families for the custom pickers, each marked monospaced or not. */
export function useInstalledFonts(): FontList {
  const [list, setList] = useState<FontList>({ status: 'loading' });
  useEffect(() => {
    let live = true;
    void installedFamilies().then(names => names && classified(names)).then(fonts => {
      if (live) setList(fonts ? { status: 'ready', fonts } : { status: 'failed' });
    });
    return () => { live = false; };
  }, []);
  return list;
}

let missing: readonly MissingFont[] = [];
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
/** The custom fonts dropped at start because they were gone, for Settings to say so until the fonts are chosen again. */
export const missingFonts = () => missing;
export const useMissingFonts = () => useSyncExternalStore(subscribe, missingFonts);
export function clearMissingFonts() {
  if (!missing.length) return;
  missing = [];
  listeners.forEach(listener => listener());
}

/** At start, in the main window: a saved custom family that is no longer installed is dropped and its slot takes the
 * default (Custom with neither left becomes Default); this also settles preferences from before 0.4.0 (fontChoiceOf).
 * Nothing is dropped without the list: when it can't be read the names stay. */
export async function checkSavedFonts() {
  if (!fontSlots.some(slot => desktopState()[slot])) return;
  const names = await installedFamilies();
  if (!names) return;
  const checked = checkedFontChoice(desktopState(), names);
  setDesktop(checked.choice);
  if (!checked.missing.length) return;
  missing = checked.missing;
  listeners.forEach(listener => listener());
  reportDiagnostic({ kind: 'action', message: 'custom font missing', data: { slots: missing.map(font => font.slot).join(',') } });
}
