export interface GatewayStep {
  text?: string;
  chunks?: { text: string; delay?: number; thought?: boolean }[];
  calls?: { name: string; args: Record<string, unknown> }[];
  status?: number;
  message?: string;
}
export interface Gateway {
  port: number;
  requests: { url: string; title: boolean; request: string; step: number; plan?: string }[];
  plans: Record<string, GatewayStep[]>;
  close(): Promise<void>;
}
export const MODEL: { name: string; displayName: string };
export const OTHER_MODEL: { name: string; displayName: string };
export function startGateway(options?: { port?: number; plans?: Record<string, GatewayStep[]>; log?: (line: string) => void; extraModels?: number; tls?: { key: Buffer; cert: Buffer } }): Promise<Gateway>;
