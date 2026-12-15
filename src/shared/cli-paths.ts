// Where each CLI's executable is on a machine when the user says so (Settings → CLI locations). A path set there wins
// over what Lectern finds itself (backend/login-shell.ts): its directory goes first on the PATH Lectern uses on that
// machine (backend/transport.ts shellEnvironment), so the CLI is run by its name everywhere and finds what lies beside
// it (an npm install's `node`). Kept per machine in the main process (main/cli-paths-store.ts).
import { isCliKind, type CliKind } from './cli-kinds';
import type { MessageKey } from './i18n';
import type { WorkspaceEndpoint } from './types';

export type CliPaths = Partial<Record<CliKind, string>>;
/** One machine's paths: this computer (`local`) or an SSH machine by host and port. */
export interface CliPathsEntry { kind: 'local' | 'ssh'; host?: string; port?: number; paths: CliPaths }

/** Whether two endpoints are the same machine (an SSH machine is its host and port). */
export function sameMachine(a: Pick<WorkspaceEndpoint, 'kind' | 'host' | 'port'>, b: Pick<WorkspaceEndpoint, 'kind' | 'host' | 'port'>): boolean {
  return a.kind === b.kind && (a.kind !== 'ssh' || (a.host === b.host && (a.port ?? null) === (b.port ?? null)));
}

/** Why `value` cannot be where `kind` is, as a message key; undefined when it can. The file must be named as the CLI:
 * Lectern runs it by that name (a different name wants a link of that name). Its directory goes on a PATH, which
 * a colon would split. */
export function cliPathProblem(kind: CliKind, value: string): MessageKey | undefined {
  if (!value.startsWith('/')) return 'cliPaths.notAbsolute';
  if (/[\x00-\x1f\x7f]/.test(value)) return 'cliPaths.controlCharacters';
  if (value.length > 4096) return 'cliPaths.tooLong';
  const at = value.lastIndexOf('/');
  if (value.slice(at + 1) !== kind) return 'cliPaths.wrongName';
  if (value.slice(0, at).includes(':')) return 'cliPaths.colon';
  return undefined;
}

/** The paths of one machine as saved: only CLIs Lectern knows, each a usable path. Throws on anything else. */
export function validCliPaths(value: unknown): CliPaths {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid CLI paths');
  const paths: CliPaths = {};
  for (const [kind, path] of Object.entries(value)) {
    if (!isCliKind(kind)) throw new Error('Invalid CLI');
    if (path === undefined || path === '') continue;
    if (typeof path !== 'string' || cliPathProblem(kind, path)) throw new Error(`Invalid ${kind} path`);
    paths[kind] = path;
  }
  return paths;
}
