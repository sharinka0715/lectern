export function noisePng(bytes: number, seed?: number): Buffer;
export function bigPrompt(i: number): string;
export function bigReply(i: number): string;
export interface BigHistoryOptions {
  codexHome: string; thread: string; cwd: string; turns?: number; compactEvery?: number; imageEvery?: number; imageBytes?: number;
  rewindAt?: number; fork?: boolean; zst?: boolean; start?: number; prompt?: (i: number) => string; reply?: (i: number) => string;
}
export function writeBigHistory(options: BigHistoryOptions): { files: string[]; thread: string; fork?: string; shown: string[] };
