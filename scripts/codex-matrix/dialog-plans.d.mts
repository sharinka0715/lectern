import type { ModelInfo, PlanStep } from './fake-codex.mjs';

export const MCP_SERVER_TOML: string;
export const ASYNC_MODELS: ModelInfo[];
export const DIALOG_PLANS: Record<string, PlanStep[]>;
export const ASYNC_QUESTIONS: { title: string; options?: string[] }[];
export function asyncReplies(body: unknown, fresh?: boolean): [number, string][];
