export const GOOGLE_HOSTS: string[];
export function googleToken(options: { email: string; refresh?: string }): string;
export interface FakeGoogle {
  url: string; ca: string; env: Record<string, string>;
  /** Refresh tokens refused with invalid_grant. */
  revoked: Set<string>;
  /** Refreshes refused, answered, and requests or hosts it does not serve. */
  refused: string[]; readonly refreshes: number; external: string[];
  close(): Promise<void>;
}
export function startFakeGoogle(): Promise<FakeGoogle>;
