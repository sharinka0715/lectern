export function findAgy(env?: NodeJS.ProcessEnv): string | undefined;
export interface AgySandbox {
  root: string;
  home: string;
  state: string;
  env: Record<string, string>;
  folder(name: string, trusted?: boolean): { path: string; trusted: boolean };
  trust(paths: string[]): void;
  /** Removes the sandbox, once agy has exited (stopAgyServer). */
  remove(): void;
}
export function vertexCertificates(dir?: string): { ca: string; key: Buffer; cert: Buffer };
export function agySandbox(options: { gatewayPort: number; root?: string; adc?: { ca: string } }): AgySandbox;
export function askBeforeTools(tmux: (...args: string[]) => string, target: string): Promise<void>;
export function stopAgyServer(server: { tmux(...args: string[]): string; kill(): void }, timeout?: number): Promise<void>;
