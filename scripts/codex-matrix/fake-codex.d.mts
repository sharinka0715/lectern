import type { CodexCertificates } from './sandbox.mjs';

export const MARKER: RegExp;
export const FAKE_MODEL: string;
export const OTHER_MODEL: string;
export const CODE_MODEL: string;
export type ModelInfo = Record<string, unknown> & { slug: string; display_name: string };
export function modelInfo(options: { slug: string; displayName?: string; contextWindow?: number; autoCompact?: number | null; priority?: number;
  efforts?: string[]; defaultEffort?: string; codeMode?: boolean; extra?: Record<string, unknown> }): ModelInfo;
export const MODELS: ModelInfo[];

/** A tool call: a function tool (`namespace` for namespaced ones) or a freeform one (`custom`: 'apply_patch', 'exec'). */
export type CodexCall = { name: string; args?: Record<string, unknown> | string; namespace?: string } | { custom: string; input: string };
export interface CodexUsage { input?: number; cached?: number; output?: number; reasoning?: number; total?: number }
export interface QuotaWindow { used: number; windowMinutes: number; resetsIn?: number }
export interface Quota {
  plan?: string;
  primary?: QuotaWindow;
  secondary?: QuotaWindow;
  credits?: { hasCredits?: boolean; unlimited?: boolean; balance?: string | number };
  additional?: { name: string; primary?: QuotaWindow; secondary?: QuotaWindow }[];
}
/** One answer to one model request. */
export interface CodexStep {
  /** The assistant message, streamed in pieces (or `chunks` with their own delays). */
  text?: string;
  chunks?: { text: string; delay?: number; gate?: string }[];
  phase?: 'commentary' | 'final_answer';
  /** A reasoning summary, streamed before the text (an array: several parts); `reasoningMs` between pieces. */
  reasoning?: string | string[];
  reasoningMs?: number;
  calls?: CodexCall[];
  /** The usage reported in response.completed (the context Codex shows: input + output). */
  usage?: CodexUsage;
  /** false: Codex samples again without a tool call. */
  endTurn?: boolean;
  /** A remote compaction's output item (the opaque summary). */
  compaction?: string;
  /** This answer's quota headers instead of the fake's (null: none). */
  quota?: Quota | null;
  headers?: Record<string, string>;
  delayMs?: number;
  /** Wait for fake.release(gate). */
  gate?: string;
  /** Failures: an HTTP status (`body` replaces the error envelope), response.failed, response.incomplete, an `error`
   * event, a stream closed before response.completed, nothing for `hangMs` then closed. */
  status?: number; message?: string; type?: string; code?: string | null; body?: unknown;
  failed?: { code?: string; message?: string };
  incomplete?: string;
  error?: { code?: string; message?: string };
  drop?: boolean;
  hangMs?: number;
}
export interface StepContext { body: any; kind: RequestKind; plan?: string; step: number; text?: string; requests: FakeRequest[] }
export type PlanStep = CodexStep | ((context: StepContext) => CodexStep);
export type RequestKind = 'main' | 'title' | 'compact';
export interface FakeRequest {
  at: string; path: string; host?: string; kind: RequestKind; plan?: string; step: number; model?: string; effort?: string;
  /** The Authorization scheme only (never the token). */
  auth?: string;
  /** A remote compaction (compaction_trigger). */
  remote: boolean;
  encoding?: string; tools: string[]; items: number;
  body: any; headers: Record<string, unknown>;
}
export interface FakeRecord { at: string; path?: string; host?: string; method?: string; auth?: string; websocket?: boolean; mcp?: string; absent?: boolean; proxy?: 'http' | 'connect' | 'mitm'; target?: string; error?: string }
export interface FakeCodexOptions {
  port?: number;
  plans?: Record<string, PlanStep[]>;
  models?: ModelInfo[];
  /** Default QUOTAS.both; null: none. */
  quota?: Quota | null;
  /** A step's usage when it names none. */
  usage?: CodexUsage;
  chunkMs?: number;
  /** Answer the model list this late (a slow network: Codex 0.177.4 shows its box but keeps loading until it has the list). */
  modelsDelayMs?: number;
  /** Workspace names by ChatGPT account id (the workspace check's `name`; null: a personal workspace). */
  workspaces?: Record<string, string | null>;
  /** Answer refresh-token grants with a new refresh token (the old one refused after), instead of refusing every refresh. */
  rotate?: boolean;
  /** true: a throwaway CA for the 'chatgpt' sign-in (fake.ca). */
  tls?: true | CodexCertificates;
  logFile?: string;
  log?: (entry: Record<string, unknown>) => void;
}
export interface FakeCodex {
  port: number; url: string; models: ModelInfo[]; plans: Record<string, PlanStep[]>;
  ca?: string; tls?: CodexCertificates;
  /** Every /responses request. */
  requests: FakeRequest[];
  /** Paths it does not fake (404). */
  unknown: FakeRecord[];
  /** Refused proxy targets (`host:443` for CONNECT, a URL for plain HTTP). */
  external: FakeRecord[];
  /** The other faked endpoints (catalog, usage, accounts, plugins, MCP, WebSocket attempts, TLS ends). */
  others: FakeRecord[];
  release(gate: string): void;
  waiting(gate: string): number;
  setQuota(quota: Quota | null): void;
  /** Refresh tokens refused (each used one, with `rotate`); accounts whose workspace check answers 401; the refreshes answered. */
  revoked: Set<string>;
  revokedAccounts: Set<string>;
  refreshes: { at: string }[];
  workspaces: Record<string, string | null>;
  readonly quota: Quota | null;
  waitFor(test: (request: FakeRequest) => boolean, options?: { timeout?: number; from?: number }): Promise<FakeRequest>;
  close(): Promise<void>;
}
export function startFakeCodex(options?: FakeCodexOptions): Promise<FakeCodex>;
export const QUOTAS: { both: Quota; weekly: Quota; none: null };
export const DEFAULT_QUOTA: Quota;
export function quotaHeaders(quota: Quota | null | undefined): Record<string, string>;
export function usagePayload(quota?: Quota): Record<string, unknown>;
export const call: {
  exec(js: string): CodexCall;
  execShell(cmd: string, args?: Record<string, unknown>): CodexCall;
  execPatch(patch: string): CodexCall;
  shell(cmd: string, args?: Record<string, unknown>): CodexCall;
  patch(input: string): CodexCall;
  fn(name: string, args?: Record<string, unknown>, namespace?: string): CodexCall;
  spawn(message: string, args?: Record<string, unknown>): CodexCall;
  wait(targets: string[], timeoutMs?: number): CodexCall;
  spawnV2(taskName: string, message: string, args?: Record<string, unknown>): CodexCall;
  waitV2(timeoutMs?: number): CodexCall;
  ask(questions: { id: string; header: string; question: string; options: { label: string; description: string }[] }[]): CodexCall;
  plan(plan: { step: string; status: 'pending' | 'in_progress' | 'completed' }[], explanation?: string): CodexCall;
};
export function lastOutput(body: unknown): string;
export function agentIdOf(output: string): string;
export function textOf(content: unknown): string;
export function decodeBody(buffer: Buffer, encoding?: string): string;
export function locate(input?: unknown[]): { name?: string; index?: number; step?: number; text: string };
export function kindOf(body: unknown): RequestKind;
export function toolNames(body: unknown): string[];
export function frame(event: { type: string }): string;
export function usageOf(usage?: CodexUsage): Record<string, unknown>;
export const ev: Record<string, (...args: any[]) => Record<string, unknown>>;
export const item: Record<string, (...args: any[]) => Record<string, unknown>>;
