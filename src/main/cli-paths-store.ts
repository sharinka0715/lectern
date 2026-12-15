// Settings → CLI locations, kept in userData/cli-paths.json: per machine (this computer, an SSH host and port), where
// its CLIs are (shared/cli-paths.ts). Written as the workspace store is (a temporary file renamed over it); a file that
// cannot be read is no paths at all, never a reason not to start.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sameMachine, validCliPaths, type CliPaths, type CliPathsEntry } from '../shared/cli-paths';
import type { WorkspaceEndpoint } from '../shared/types';
import { validateWorkspace } from '../backend/transport';

/** A machine as the file keeps it: `local`, or `ssh` with its host and port. Throws on anything else. */
function machineOf(value: Partial<WorkspaceEndpoint> | undefined): Omit<CliPathsEntry, 'paths'> {
  const machine = validateWorkspace({ id: 'cli-paths', name: 'CLI paths', kind: value?.kind as WorkspaceEndpoint['kind'], host: value?.host, port: value?.port, cwd: '/' });
  return machine.kind === 'ssh' ? { kind: 'ssh', host: machine.host, ...(machine.port && { port: machine.port }) } : { kind: 'local' };
}

export class CliPathsStore {
  private entries: CliPathsEntry[] = [];
  private writes: Promise<void> = Promise.resolve();
  constructor(private readonly directory: string) {}
  private get file() { return path.join(this.directory, 'cli-paths.json'); }
  async load(): Promise<void> {
    try {
      const content = JSON.parse(await readFile(this.file, 'utf8'));
      const machines: unknown[] = Array.isArray(content?.machines) ? content.machines : [];
      this.entries = machines.flatMap(item => {
        try { return [{ ...machineOf(item as CliPathsEntry), paths: validCliPaths((item as CliPathsEntry).paths) }]; }
        catch { return []; }
      });
    } catch { this.entries = []; }
  }
  list(): CliPathsEntry[] { return structuredClone(this.entries); }
  get(machine: WorkspaceEndpoint): CliPaths { return { ...this.entries.find(entry => sameMachine(entry, machine))?.paths }; }
  /** Replaces the machine's paths (none: back to what is found). Invalid paths are refused before anything is written. */
  async set(machine: WorkspaceEndpoint, paths: unknown): Promise<CliPaths> {
    const target = machineOf(machine), valid = validCliPaths(paths);
    this.entries = [...this.entries.filter(entry => !sameMachine(entry, target)), ...Object.keys(valid).length ? [{ ...target, paths: valid }] : []];
    const contents = JSON.stringify({ machines: this.entries }, null, 2);
    this.writes = this.writes.catch(() => {}).then(async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await writeFile(`${this.file}.tmp`, contents, { mode: 0o600 });
      await rename(`${this.file}.tmp`, this.file);
    });
    await this.writes;
    return { ...valid };
  }
  /** Pending writes are on disk (shutdown). */
  flush(): Promise<void> { return this.writes.catch(() => {}); }
}
