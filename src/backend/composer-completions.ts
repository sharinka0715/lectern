import type { ChatView, CompletionItem, CompletionQuery, Workspace } from '../shared/types';
import { readCommandCatalog } from './completion-catalog';
import { CLI_COMMANDS } from '../shared/cli-commands';
import { cliOf } from '../shared/cli-kinds';
import type { WorkspaceArtifacts } from './artifacts';
import { validateWorkspace, type Transport } from './transport';
import { t } from '../shared/i18n';
import type { FileIndex } from './file-index';

/** Only two live requests (one per split). File names come from a bounded in-memory
 * index per workspace folder (file-index.ts), built when a conversation opens. */
export class ComposerCompletions {
  private active = new Map<ChatView, { request: string; controller: AbortController; workspace: string }>();
  private catalogs = new Map<string, { key: string; items: CompletionItem[]; until: number }>();
  /** Folders of a CLI other than Claude Code: the machine's skills its backend lists there (CliBackend.skillCatalog,
   * Antigravity CLI's from agy), the last read and the one under way. Claude Code's are read here (completion-catalog.ts). */
  private cliCatalogs = new Map<string, { key: string; items?: CompletionItem[]; readAt: number; loading?: Promise<CompletionItem[]> }>();
  constructor(private transport: Transport, private files: Pick<WorkspaceArtifacts, 'complete'> & { fileIndex?: Pick<FileIndex, 'prefetch' | 'reset' | 'subscribe'> },
    private cliSkills?: (ws: Workspace) => Promise<CompletionItem[]>) {}

  /** A conversation in this workspace was opened: index its working directory in the background (and, in an
   * Antigravity CLI folder, read its skills, which takes agy a moment to start). */
  prefetchFiles(ws: Workspace) {
    validateWorkspace(ws); this.files.fileIndex?.prefetch(ws);
    if (cliOf(ws) !== 'claude') void this.cliCatalog(ws, 60_000).catch(() => {});
  }
  /** The CLI's skills in this folder: with `maxAge`, a read at most that old (else wait for a new one); without, the last
   * read even when old (a new one starts after a minute). One read at a time per folder. */
  private cliCatalog(ws: Workspace, maxAge?: number): Promise<CompletionItem[]> {
    const key = JSON.stringify(ws), cached = this.cliCatalogs.get(ws.id), same = cached?.key === key ? cached : undefined;
    const age = same?.items ? Date.now() - same.readAt : Infinity;
    if (same?.items && (maxAge === undefined ? age <= 60_000 || same.loading : age <= maxAge)) return Promise.resolve(same.items);
    if (same?.loading) return same.loading;
    if (!this.cliSkills) return Promise.resolve([]);
    const loading = this.cliSkills(ws).then(items => {
      if (this.cliCatalogs.get(ws.id)?.loading === loading) this.cliCatalogs.set(ws.id, { key, items, readAt: Date.now() });
      return items;
    }, error => {
      const now = this.cliCatalogs.get(ws.id);
      if (now?.loading === loading) { if (now.items) delete now.loading; else this.cliCatalogs.delete(ws.id); }
      throw error;
    });
    if (this.cliCatalogs.size >= 32 && !cached) this.cliCatalogs.delete(this.cliCatalogs.keys().next().value!);
    this.cliCatalogs.set(ws.id, { key, readAt: same?.readAt ?? 0, ...same?.items && { items: same.items }, loading });
    return same?.items && maxAge === undefined ? Promise.resolve(same.items) : loading;
  }
  /** Called with the workspace ID whenever a scan lands, so an open `@` list can refresh. */
  onFilesUpdated(listener: (workspaceId: string) => void): () => void { return this.files.fileIndex?.subscribe(listener) ?? (() => {}); }

  cancel(view: ChatView, request: string) {
    const slot = this.active.get(view);
    if (slot?.request === request) { this.active.delete(view); slot.controller.abort(); }
  }
  reset(id?: string) {
    for (const [view, slot] of this.active) if (!id || id === slot.workspace) this.cancel(view, slot.request);
    if (id) { this.catalogs.delete(id); this.cliCatalogs.delete(id); } else { this.catalogs.clear(); this.cliCatalogs.clear(); }
    this.files.fileIndex?.reset(id);
  }
  /** Whether a slash name is one of the machine's installed skills or custom commands. */
  async isInstalled(ws: Workspace, name: string, isolated = false): Promise<boolean> {
    validateWorkspace(ws);
    if (cliOf(ws) !== 'claude') {
      // A skill added a moment ago is not in an older read: read again (unless just read) before refusing.
      const has = (items: CompletionItem[]) => items.some(item => item.value.toLowerCase() === name.toLowerCase());
      return has(await this.cliCatalog(ws)) || has(await this.cliCatalog(ws, 3000));
    }
    const key = JSON.stringify([ws, isolated]);
    let cached = this.catalogs.get(ws.id);
    if (!cached || cached.until < Date.now() || cached.key !== key) {
      const items = await readCommandCatalog(this.transport, ws, new AbortController().signal, isolated);
      cached = { key, items, until: Date.now() + 20_000 };
      if (this.catalogs.size >= 32) this.catalogs.delete(this.catalogs.keys().next().value!);
      this.catalogs.set(ws.id, cached);
    }
    const wanted = name.toLowerCase();
    return cached.items.some(item => item.value.toLowerCase() === wanted);
  }
  async query(ws: Workspace, view: ChatView, request: string, query: CompletionQuery, isolated = false): Promise<CompletionItem[]> {
    validateWorkspace(ws);
    if (!(view === 'primary' || view === 'secondary') || typeof request !== 'string' || !/^[\w-]{1,80}$/.test(request) ||
      !query || (query.kind !== 'slash' && query.kind !== 'mention' && query.kind !== 'skill') || typeof query.prefix !== 'string' || query.prefix.length > 1024 || /[\x00-\x1f\x7f]/.test(query.prefix)) throw new Error(t('backend.invalidCompletion'));
    const old = this.active.get(view);
    if (old) this.cancel(view, old.request);
    const controller = new AbortController(), { signal } = controller;
    this.active.set(view, { request, workspace: ws.id, controller });
    try {
      if (query.kind === 'mention') {
        const results = await this.files.complete(ws, query.prefix, signal);
        return signal.aborted ? [] : results;
      }
      const commands = CLI_COMMANDS[cliOf(ws)];
      // A skill sigil (Codex CLI's `$`) only where the CLI has one.
      if (query.kind === 'skill' && !commands.skills) return [];
      if (cliOf(ws) !== 'claude') {
        // The read goes on for the next request when this one is cancelled (a keystroke later).
        const skills = await Promise.race([this.cliCatalog(ws), new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))]);
        if (signal.aborted) return [];
        return query.kind === 'skill' ? commands.skills!.matching(query.prefix, skills) : commands.matching(query.prefix, skills);
      }
      const key = JSON.stringify([ws, isolated]);
      let cached = this.catalogs.get(ws.id);
      if (!cached || cached.until < Date.now() || cached.key !== key) {
        const catalog = await readCommandCatalog(this.transport, ws, signal, isolated);
        if (signal.aborted) return [];
        cached = { key, items: catalog, until: Date.now() + 20_000 };
        if (this.catalogs.size >= 32) this.catalogs.delete(this.catalogs.keys().next().value!);
        this.catalogs.set(ws.id, cached);
      }
      return CLI_COMMANDS.claude.matching(query.prefix, cached.items);
    } catch (error) {
      if (signal.aborted) return [];
      if (query.kind === 'slash') return CLI_COMMANDS[cliOf(ws)].matching(query.prefix);
      throw error;
    }
    finally { if (this.active.get(view)?.controller === controller) this.active.delete(view); }
  }
}
