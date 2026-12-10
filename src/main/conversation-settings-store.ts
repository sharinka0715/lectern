import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { agyLaunchChoices, conversationSettingsKey, type AgyLaunchChoices, type ConversationSettingsRecord } from '../shared/conversation-settings';
import type { WorkspaceEndpoint } from '../shared/types';

/** The file's key for Antigravity CLI gateway launches (record keys are JSON arrays; older versions skip it). */
const AGY_LAUNCH = 'agyLaunch';

export class ConversationSettingsStore {
  private records = new Map<string, ConversationSettingsRecord>();
  /** Antigravity CLI through an enterprise model gateway: the model and effort each conversation last ran with (Lectern
   * started it so, or switched its model), for its next resume. Apart from the settings file, which stays unasked. */
  private launches = new Map<string, AgyLaunchChoices>();
  private writes = Promise.resolve();
  constructor(private readonly directory: string) {}

  async load() {
    const text = await readFile(path.join(this.directory, 'conversation-settings.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return '{}';
    });
    const entries: Record<string, unknown> = JSON.parse(text);
    for (const [key, value] of Object.entries(entries)) {
      if (!value || typeof value !== 'object' || !('settingsFile' in value)) continue;
      const { settingsFile } = value;
      if (settingsFile === null || typeof settingsFile === 'string') this.records.set(key, { settingsFile });
    }
    const launches = entries[AGY_LAUNCH];
    if (launches && typeof launches === 'object') for (const [key, value] of Object.entries(launches)) {
      const launch = agyLaunchChoices(value);
      if (launch) this.launches.set(key, launch);
    }
  }

  get(target: WorkspaceEndpoint, sessionId: string): ConversationSettingsRecord | undefined {
    const record = this.records.get(conversationSettingsKey(target, sessionId));
    return record && { ...record };
  }

  save(target: WorkspaceEndpoint, sessionId: string, settingsFile: string | null, inherit = false): Promise<void> {
    const key = conversationSettingsKey(target, sessionId);
    return this.write(() => inherit && this.records.has(key) ? undefined : { records: new Map(this.records).set(key, { settingsFile }) });
  }

  agyLaunch(target: WorkspaceEndpoint, sessionId: string): AgyLaunchChoices | undefined {
    const launch = this.launches.get(conversationSettingsKey(target, sessionId));
    return launch && { ...launch };
  }
  saveAgyLaunch(target: WorkspaceEndpoint, sessionId: string, launch: AgyLaunchChoices): Promise<void> {
    const value = agyLaunchChoices(launch) ?? {};
    return this.write(() => ({ launches: new Map(this.launches).set(conversationSettingsKey(target, sessionId), value) }));
  }
  /** A new chat's launch for the conversation agy named after its first message (which lists it once this app no
   * longer knows the chat's own id), unless that has its own. */
  inherit(target: WorkspaceEndpoint, from: string, to: string): Promise<void> {
    const source = conversationSettingsKey(target, from), key = conversationSettingsKey(target, to);
    if (!this.launches.has(source) || this.launches.has(key)) return Promise.resolve();
    return this.write(() => this.launches.has(key) ? undefined : { launches: new Map(this.launches).set(key, { ...this.launches.get(source) }) });
  }

  /** `change`: the maps to write (one may stay), or undefined to write nothing; kept once on disk. */
  private write(change: () => { records?: Map<string, ConversationSettingsRecord>; launches?: Map<string, AgyLaunchChoices> } | undefined): Promise<void> {
    const save = this.writes.catch(() => {}).then(async () => {
      const next = change();
      if (!next) return;
      const records = next.records ?? this.records, launches = next.launches ?? this.launches;
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const file = path.join(this.directory, 'conversation-settings.json');
      await writeFile(file + '.tmp', JSON.stringify({ ...Object.fromEntries(records), ...(launches.size && { [AGY_LAUNCH]: Object.fromEntries(launches) }) }, null, 2), { mode: 0o600 });
      await rename(file + '.tmp', file);
      this.records = records;
      this.launches = launches;
    });
    this.writes = save;
    return save;
  }
}
