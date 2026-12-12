import type { FakeCodex } from './fake-codex.mjs';

export const API_KEY_ENV: string;
export const CHATGPT_HOSTS: string[];
export function findCodex(env?: NodeJS.ProcessEnv): string | undefined;
export function codexVersion(binary?: string, env?: NodeJS.ProcessEnv): string | undefined;
export function fakeJwt(claims: Record<string, unknown>): string;
export function chatgptAuth(options?: { plan?: string; email?: string; account?: string; user?: string }): Record<string, unknown>;
export function tomlString(value: unknown): string;
export function configToml(options: { mode?: CodexSignIn; fakeUrl: string; model?: string; effort?: string; trusted?: string[]; catalog?: string;
  daemon?: boolean; features?: Record<string, boolean | number | string>; extra?: string }): string;
export interface CodexCertificates { dir: string; ca: string; key: Buffer; cert: Buffer; hosts: string[] }
export function codexCertificates(dir?: string, hosts?: string[]): CodexCertificates;

/** 'provider': a custom Responses provider with an API key; 'chatgpt': the built-in openai provider, forged ChatGPT sign-in. */
export type CodexSignIn = 'provider' | 'chatgpt';
export interface CodexSandboxOptions {
  fake: FakeCodex;
  binary?: string;
  mode?: CodexSignIn;
  root?: string;
  /** Default: the fake's first model (gpt-fake). */
  model?: string;
  effort?: string;
  /** Let the TUI start its background app-server (default off; start() then also leaves out --no-daemon). */
  daemon?: boolean;
  /** More [features] entries, e.g. { default_mode_request_user_input: true } (the question card in Default mode). */
  features?: Record<string, boolean | number | string>;
  /** More TOML appended after every table. */
  extra?: string;
  /** The forged ChatGPT account. */
  plan?: string;
  email?: string;
  account?: string;
  /** false: no model_catalog_json (a custom provider's list is then just the configured slug). */
  catalog?: boolean;
}
interface PrivateTmuxServer { dir: string; socket: string; env: NodeJS.ProcessEnv; tmux(...args: string[]): string; kill(): void; cleanup(): void }
export interface CodexSandbox {
  root: string; home: string; codexHome: string; work: string; untrusted: string; tmp: string; bin: string;
  mode: CodexSignIn; binary: string; configFile: string; catalog: string; fake: FakeCodex;
  /** The sandbox's variables (HOME, CODEX_HOME, TMPDIR, proxies, the CA or the API key, …), see apply(). */
  env: Record<string, string>;
  /** A whole environment from nothing (PATH with bin/ first): for start() and run(). */
  launchEnv: Record<string, string>;
  folder(name: string, options?: { trusted?: boolean; git?: boolean }): string;
  trust(folder: string): void;
  /** Put env over `target` (default process.env), drop the host's OPENAI_*, CODEX_*, TMUX*; returns the undo. */
  apply(target?: NodeJS.ProcessEnv): () => void;
  /** CODEX_HOME/sessions/…/rollout-*.jsonl(.zst), sorted. */
  rollouts(): string[];
  run(args: string[], options?: import('node:child_process').ExecFileSyncOptions): string;
  readonly server: PrivateTmuxServer;
  tmux(...args: string[]): string;
  start(options?: { args?: string[]; cwd?: string; name?: string; width?: number; height?: number; daemon?: boolean }): string;
  screen(target?: string, options?: { ansi?: boolean }): string;
  waitScreen(test: (screen: string) => boolean, options?: { target?: string; timeout?: number; what?: string }): Promise<string>;
  send(text: string, options?: { target?: string; enter?: boolean; timeout?: number }): Promise<void>;
  processes(): number[];
  /** Linux: connections past the proxy; undefined elsewhere. */
  connections(): { pid: number; remote: string; state: string }[] | undefined;
  /** Stop everything of the sandbox by PID; the PIDs that had to be signalled. */
  stop(options?: { timeout?: number }): Promise<number[]>;
  /** stop(), then delete the sandbox. */
  remove(options?: { timeout?: number }): Promise<number[]>;
}
export function codexSandbox(options: CodexSandboxOptions): CodexSandbox;
export function codexIdle(screen: string): boolean;
export function readJsonl(file: string): any[];
export function descendants(pid: number): number[];
export function sandboxProcesses(codexHome: string): number[];
export function outsideConnections(pids: number[]): { pid: number; remote: string; state: string }[] | undefined;
export function stopCodexServer(server: { tmux(...args: string[]): string; kill(): void }, options?: { timeout?: number }): Promise<number[]>;
