export interface GatewayStep {
  text?: string;
  /** `gate`: the chunk waits until release(gate). */
  chunks?: { text: string; delay?: number; gate?: string; thought?: boolean }[];
  calls?: { name: string; args: Record<string, unknown> }[];
  status?: number;
  message?: string;
}
export interface Gateway {
  port: number;
  /** `media`: the types of images or files sent with the newest typed request. `thinking`: generationConfig.thinkingConfig. */
  requests: { at: string; arrived?: number; wireBytes?: number; bodyBytes?: number; url: string; title: boolean; request: string; step: number; plan?: string; media: string[]; thinking?: { thinkingLevel?: string; thinkingBudget?: number; includeThoughts?: boolean } }[];
  plans: Record<string, GatewayStep[]>;
  setCatalogDelay(ms: number): void;
  /** Lets the chunks waiting on this gate go (now, or as soon as they reach it). */
  release(gate: string): void;
  waiting(gate: string): number;
  close(): Promise<void>;
}
export const MODEL: { name: string; displayName: string };
export const OTHER_MODEL: { name: string; displayName: string };
export function startGateway(options?: { port?: number; plans?: Record<string, GatewayStep[]>; log?: (line: string) => void; extraModels?: number; modelIds?: string[]; tls?: { key: Buffer; cert: Buffer }; catalogDelay?: number; profile?: boolean }): Promise<Gateway>;
