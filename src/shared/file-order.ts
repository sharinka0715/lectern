import { localeTag } from './i18n';

/*
 * One order for every file list Lectern shows (the file panel's folder listing, `@` completion, the folder picker,
 * the changed-files list), local or SSH alike. It is VS Code's explorer default (explorer.sortOrder "default" and
 * explorer.sortOrderLexicographicOptions "default": FileSorter in workbench/contrib/files/browser/views/explorerViewer.ts
 * with compareFileNamesDefault in base/common/comparers.ts): folders first, then
 * `new Intl.Collator(locale, { numeric: true })`, names equal to it (foo1, foo01) shorter first. The collator compares
 * letters without case first, so case only orders names that are otherwise the same ("a", "A", "B", "b2", "b10"), and
 * follows the locale (Chinese by pinyin in zh-CN). Lectern adds two rules: names starting with "." come first (the
 * collator puts "_" and "-" before "."), and code unit order last, so names VS Code leaves tied still have one order.
 */

const collators = new Map<string, Intl.Collator>();
function collator(locale: string) {
  let found = collators.get(locale);
  if (!found) collators.set(locale, found = new Intl.Collator(locale, { numeric: true }));
  return found;
}

/** Two names in one folder; `locale` defaults to the interface language. */
export function compareFileNames(a: string, b: string, locale: string = localeTag()): number {
  return Number(!a.startsWith('.')) - Number(!b.startsWith('.'))
    || collator(locale).compare(a, b)
    || a.length - b.length
    || (a < b ? -1 : a > b ? 1 : 0);
}

/** Entries of one folder: folders first, then by name. */
export function compareFileEntries(a: { name: string; kind: string }, b: { name: string; kind: string }): number {
  return Number(b.kind === 'directory') - Number(a.kind === 'directory') || compareFileNames(a.name, b.name);
}

/** Relative paths ("src/lib/a.ts") in the explorer tree's order: name by name, a folder (and what is in it) before
 * the files beside it, a folder before its contents. `aDir`/`bDir`: the last name is a folder; so is one ending in "/". */
export function compareFilePaths(a: string, b: string, aDir = a.endsWith('/'), bDir = b.endsWith('/')): number {
  const x = a.replace(/\/+$/, '').split('/'), y = b.replace(/\/+$/, '').split('/');
  for (let i = 0; ; i++) {
    if (i >= x.length || i >= y.length) return x.length - y.length;
    const xFolder = i < x.length - 1 || aDir, yFolder = i < y.length - 1 || bDir;
    if (xFolder !== yFolder) return xFolder ? -1 : 1;
    const order = compareFileNames(x[i], y[i]);
    if (order) return order;
  }
}

/** A folder listing is read from the machine this many entries at a time and sorted as a whole: pages of one read
 * are in order with each other. Only a folder with more entries than this has reads sorted on their own. */
export const LISTING_CHUNK = 10_000;
/** The most a read of LISTING_CHUNK entries can print: a name is at most 255 bytes on Linux, 255 characters on macOS. */
export const LISTING_BYTES = LISTING_CHUNK * 1040;
/** The entry number the read holding `offset` starts after. */
export const listingChunk = (offset: number) => offset - offset % LISTING_CHUNK;

/** The page at `offset` of one sorted read (`more`: the folder has entries after it). The next page is in this read
 * or starts the next one: entries left out (names that cannot be shown) do not move the next read. */
export function listingPage<T>(sorted: readonly T[], offset: number, size: number, more: boolean): { items: T[]; nextOffset?: number } {
  const start = listingChunk(offset), from = offset - start;
  const nextOffset = from + size < sorted.length ? offset + size : more ? start + LISTING_CHUNK : undefined;
  return { items: sorted.slice(from, from + size), ...(nextOffset !== undefined ? { nextOffset } : {}) };
}
