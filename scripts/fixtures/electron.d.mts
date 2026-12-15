import type { ElectronApplication } from 'playwright';

export const RETRIES: number;
/** Guards `screenshot` of this page and of its locators (through their shared prototypes). */
export function guardScreenshots<P extends object>(page: P): P;
/** The sidebar layout a test's app starts with unless its env names one ('' leaves it out: the app asks). */
export const SIDEBAR_LAYOUT: 'separate';
export function withSidebarLayout<O extends { env?: Record<string, string | undefined> }>(options?: O): O;
/** LECTERN_SHELL_LOOKUP=0 unless its env names it: a test's app never runs this machine's own shell profile. */
export function withoutShellLookup<O extends { env?: Record<string, string | undefined> }>(options?: O): O;
export const _electron: { launch(options?: Parameters<typeof import('playwright')._electron.launch>[0]): Promise<ElectronApplication> };
