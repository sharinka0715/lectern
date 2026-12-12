import type { ModelInfo, PlanStep } from './fake-codex.mjs';

export const PERSISTENT_MODEL: ModelInfo & { slug: string };
export const PERSISTENT_PLANS: Record<string, PlanStep[]>;
