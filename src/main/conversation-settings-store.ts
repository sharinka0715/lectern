import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { agyLaunchChoices, conversationSettingsKey, type AgyLaunchChoices, type ConversationSettingsRecord } from '../shared/conversation-settings';
import type { WorkspaceEndpoint } from '../shared/types';

/** The file's key for Antigravity CLI gateway launches (record keys are JSON arrays; older versions skip it). */
const AGY_LAUNCH = 'agyLaunch';
/** And for the conversations agy named for new chats: Lectern's id → agy's (the newest AGY_CONVERSATIONS_MAX). */
const AGY_CONVERSATIONS = 'agyConversations', AGY_CONVERSATIONS_MAX = 4096;
/** And Codex CLI's: Lectern's id of a new chat → the thread Codex started for it (the newest AGY_CONVERSATIONS_MAX). */
const CODEX_CONVERSATIONS = 'codexConversations';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class ConversationSettingsStore {
  private records = new Map<string, ConversationSettingsRecord>();
  /** Antigravity CLI through an enterprise model gateway: the model and effort each conversation last ran with (Lectern
   * started it so, or switched its model), for its next resume. Apart from the settings file, which stays unasked. */
  private launches = new Map<string, AgyLaunchChoices>();
  /** Antigravity CLI: the conversation agy named for each new chat Lectern started (its id is Lectern's, agy names one
   * after the first message), so that the chat is still that conversation once its pane is gone and Lectern restarts. */
  private conversations = new Map<string, string>();
  /** Codex CLI: the same for the threads Codex started for Lectern's new chats (its status line names them). */
  private threads = new Map<string, string>();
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
    const conversations = entries[AGY_CONVERSATIONS];
    if (conversations && typeof conversations === 'object') for (const [session, conversation] of Object.entries(conversations)) {
      if (UUID.test(session) && typeof conversation === 'string' && UUID.test(conversation)) this.conversations.set(session, conversation);
    }
    const threads = entries[CODEX_CONVERSATIONS];
    if (threads && typeof threads === 'object') for (const [session, thread] of Object.entries(threads)) {
      if (UUID.test(session) && typeof thread === 'string' && UUID.test(thread)) this.threads.set(session, thread);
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
  /** A new chat's settings file and launch for the conversation the CLI named after its first message (which lists it
   * once this app no longer knows the chat's own id), each unless that has its own. */
  inherit(target: WorkspaceEndpoint, from: string, to: string): Promise<void> {
    const source = conversationSettingsKey(target, from), key = conversationSettingsKey(target, to);
    const launch = () => this.launches.has(source) && !this.launches.has(key), record = () => this.records.has(source) && !this.records.has(key);
    if (!launch() && !record()) return Promise.resolve();
    return this.write(() => {
      const launches = launch() ? new Map(this.launches).set(key, { ...this.launches.get(source) }) : undefined;
      const records = record() ? new Map(this.records).set(key, { ...this.records.get(source)! }) : undefined;
      return launches || records ? { launches, records } : undefined;
    });
  }

  agyConversations(): [string, string][] { return [...this.conversations]; }
  /** `conversation` undefined: the id names its own conversation again (forgotten). */
  saveAgyConversation(sessionId: string, conversation: string | undefined): Promise<void> {
    return this.write(() => {
      if (this.conversations.get(sessionId) === conversation) return;
      const conversations = new Map(this.conversations);
      conversations.delete(sessionId);
      if (conversation) conversations.set(sessionId, conversation);
      for (const key of conversations.keys()) { if (conversations.size <= AGY_CONVERSATIONS_MAX) break; conversations.delete(key); }
      return { conversations };
    });
  }
  codexConversations(): [string, string][] { return [...this.threads]; }
  /** `thread` undefined: the id names its own thread again (forgotten). */
  saveCodexConversation(sessionId: string, thread: string | undefined): Promise<void> {
    return this.write(() => {
      if (this.threads.get(sessionId) === thread) return;
      const threads = new Map(this.threads);
      threads.delete(sessionId);
      if (thread) threads.set(sessionId, thread);
      for (const key of threads.keys()) { if (threads.size <= AGY_CONVERSATIONS_MAX) break; threads.delete(key); }
      return { threads };
    });
  }
  /** `change`: the maps to write (any may stay), or undefined to write nothing; kept once on disk. */
  private write(change: () => { records?: Map<string, ConversationSettingsRecord>; launches?: Map<string, AgyLaunchChoices>;
    conversations?: Map<string, string>; threads?: Map<string, string> } | undefined): Promise<void> {
    const save = this.writes.catch(() => {}).then(async () => {
      const next = change();
      if (!next) return;
      const records = next.records ?? this.records, launches = next.launches ?? this.launches, conversations = next.conversations ?? this.conversations;
      const threads = next.threads ?? this.threads;
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const file = path.join(this.directory, 'conversation-settings.json');
      await writeFile(file + '.tmp', JSON.stringify({ ...Object.fromEntries(records), ...(launches.size && { [AGY_LAUNCH]: Object.fromEntries(launches) }),
        ...(conversations.size && { [AGY_CONVERSATIONS]: Object.fromEntries(conversations) }),
        ...(threads.size && { [CODEX_CONVERSATIONS]: Object.fromEntries(threads) }) }, null, 2), { mode: 0o600 });
      await rename(file + '.tmp', file);
      this.records = records;
      this.launches = launches;
      this.conversations = conversations;
      this.threads = threads;
    });
    this.writes = save;
    return save;
  }
}
