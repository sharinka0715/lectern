export function findAgy(env?: NodeJS.ProcessEnv): string | undefined;
export interface AgySandbox {
  root: string;
  home: string;
  state: string;
  env: Record<string, string>;
  folder(name: string, trusted?: boolean): { path: string; trusted: boolean };
  trust(paths: string[]): void;
}
export function agySandbox(options: { gatewayPort: number; root?: string }): AgySandbox;
