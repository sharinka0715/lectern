import type { ArtifactReference, Workspace } from '../shared/types';
import type { DownloadOptions } from '../shared/downloads';
import { stat } from 'node:fs/promises';
import { posix } from 'node:path';
import { within, type AuthorizeArtifact, type PreviewTargetInfo, type WorkspaceArtifacts } from '../backend/artifacts';
import { t } from '../shared/i18n';
import type { DownloadManager } from './download-manager';
import type { HtmlPreviewRegistry, PreviewResourceResult, WorkspaceHtmlPreviewSession } from './html-preview';
import type { MediaPreviewEntry, MediaPreviewRegistry } from './media-preview';
import type { VsCodeOpenTarget } from './vscode';

interface Dialogs {
  allowOutside(workspace: Workspace, path: string): Promise<boolean>;
  saveAs(name: string): Promise<string | undefined>;
  reveal?(path: string): Promise<void> | void;
  openFile?(path: string): Promise<void> | void;
  openInVsCode?(target: VsCodeOpenTarget): Promise<void> | void;
}

/** Permission is attached to the approved target and window, never its parent. */
export class ArtifactAccess {
  private grants = new Map<string, Map<string, 'file' | 'directory'>>();
  constructor(
    private readonly getWorkspace: (id: string) => Workspace,
    private readonly artifacts: WorkspaceArtifacts,
    private readonly dialogs: Dialogs,
    private readonly htmlPreviews?: HtmlPreviewRegistry,
    private readonly downloads?: DownloadManager,
    private readonly mediaPreviews?: MediaPreviewRegistry,
  ) {}
  async reset() {
    this.grants = new Map();
    this.htmlPreviews?.clear();
    await this.mediaPreviews?.clear();
  }
  private context(id: string) {
    const workspace = this.getWorkspace(id), identity = JSON.stringify(workspace);
    const windowGrants = this.grants;
    const check = () => {
      if (windowGrants !== this.grants || JSON.stringify(this.getWorkspace(id)) !== identity) throw new Error(t('main.workspaceOrWindowChanged'));
    };
    let approved: string | undefined;
    const granted = (path: string) => [...windowGrants.get(identity) ?? []]
      .some(([allowed, type]) => allowed === path || type === 'directory' && path.startsWith(allowed.replace(/\/$/, '') + '/'));
    const authorize = async (path: string) => {
      check();
      if (granted(path)) return;
      if (!await this.dialogs.allowOutside(workspace, path)) throw new Error(t('main.outsideAccessCancelled'));
      check();
      approved = path;
    };
    const remember = (kind: 'file' | 'directory') => {
      check();
      if (!approved) return;
      const grants = windowGrants.get(identity) ?? new Map<string, 'file' | 'directory'>();
      grants.set(approved, kind);
      windowGrants.set(identity, grants);
    };
    return { workspace, identity, authorize, granted, remember, check };
  }
  /** The images a Markdown file shows (`document`, as previewed): read without a prompt when the file is in the folder or was
   * opened from outside it, and the image is in the file's directory or below it, as a browser shows a local page's images.
   * Never into a macOS privacy folder the file is not in itself (a look there would raise its prompt). */
  private async documentImages(request: ReturnType<ArtifactAccess['context']>, document: string): Promise<AuthorizeArtifact> {
    const file = await this.artifacts.locate(request.workspace, document);
    request.check();
    if (file.external && !request.granted(file.absolute)) throw new Error(t('artifacts.outsideNeedsPermission'));
    const folder = posix.dirname(file.absolute);
    return async path => {
      if (!within(path, folder) || file.privacyRoots.some(root => within(path, root) && !within(file.absolute, root)))
        throw new Error(t('artifacts.outsideNeedsPermission'));
    };
  }
  async resolve(id: string, references: ArtifactReference[], identity?: string) {
    const request = this.context(id);
    // Another pane may still show the old workspace while its inventory refreshes.
    if (identity !== undefined && request.identity !== identity) throw new Error(t('main.workspaceOrWindowChanged'));
    const matches = await this.artifacts.resolveReferences(request.workspace, references);
    request.check();
    return matches;
  }
  async list(id: string, path?: string, offset?: number) {
    const request = this.context(id);
    const result = await this.artifacts.list(request.workspace, path, offset, request.authorize);
    request.remember('directory');
    return result;
  }
  async preview(id: string, path: string, whole = false) {
    const request = this.context(id);
    let target: PreviewTargetInfo | undefined;
    const result = await this.artifacts.preview(
      request.workspace,
      path,
      request.authorize,
      whole,
      info => { target = info; },
      { streamMedia: !!this.mediaPreviews },
    );
    request.remember(result.kind === 'directory' ? 'directory' : 'file');
    if (target?.streamMedia && this.mediaPreviews) {
      let previewUrl: string;
      if (request.workspace.kind === 'local') {
        previewUrl = this.mediaPreviews.registerLocal({
          workspaceId: id,
          workspaceIdentity: request.identity,
          filePath: target.absolute,
          fileName: result.name,
          size: result.size,
          mime: result.mime,
        });
      } else {
        if (!target.stamp || target.size === undefined) throw new Error(t('artifacts.previewIncomplete'));
        const tempPath = await this.artifacts.streamToTempFile(request.workspace, path, target.size, target.stamp, request.authorize);
        request.check();
        previewUrl = this.mediaPreviews.registerTemp({
          workspaceId: id,
          workspaceIdentity: request.identity,
          filePath: tempPath,
          fileName: result.name,
          size: result.size,
          mime: result.mime,
        });
      }
      return { ...result, previewUrl };
    }
    if (result.kind === 'html' && !result.large && this.htmlPreviews && target) {
      const rootAbsolute = target.external ? posix.dirname(target.absolute) : target.base;
      let entryFile: { path: string; tempFile: boolean } | undefined;
      if (result.truncated && whole) {
        if (request.workspace.kind === 'local') {
          entryFile = { path: target.absolute, tempFile: false };
        } else if (target.stamp && target.size !== undefined) {
          const tempPath = await this.artifacts.streamToTempFile(request.workspace, path, target.size, target.stamp, request.authorize);
          request.check();
          entryFile = { path: tempPath, tempFile: true };
        }
      }
      const previewUrl = this.htmlPreviews.registerWorkspace({
        workspaceId: id,
        workspaceIdentity: request.identity,
        rootAbsolute,
        entryAbsolute: target.absolute,
        hiddenRoots: target.hiddenRoots,
        privacyRoots: target.privacyRoots,
        initialEntry: !result.truncated && result.text !== undefined ? Buffer.from(result.text, 'utf8') : undefined,
        entryFile,
      });
      return { ...result, previewUrl };
    }
    return result;
  }
  verifyMediaPreview(entry: MediaPreviewEntry): boolean {
    try {
      return JSON.stringify(this.getWorkspace(entry.workspaceId)) === entry.workspaceIdentity;
    } catch { return false; }
  }
  async readHtmlPreviewResource(
    session: WorkspaceHtmlPreviewSession,
    absolutePath: string,
    isEntry: boolean,
  ): Promise<PreviewResourceResult> {
    let workspace: Workspace;
    try { workspace = this.getWorkspace(session.workspaceId); } catch { return { ok: false, status: 404 }; }
    if (JSON.stringify(workspace) !== session.workspaceIdentity) return { ok: false, status: 404 };
    return this.artifacts.readPreviewFile(workspace, session.rootAbsolute, absolutePath, isEntry);
  }
  /** `document`: the Markdown file that shows the image (see documentImages). */
  async previewInlineImage(id: string, path: string, document?: string) {
    const request = this.context(id);
    // 聊天中的自动预览只读取工作区，目录外确认仅由显式打开文件触发；文件预览里的图片另见 documentImages。
    const authorize = document === undefined ? undefined : await this.documentImages(request, document);
    const preview = await this.artifacts.preview(request.workspace, path, authorize);
    request.check();
    if (preview.kind !== 'image' || (!preview.data && !preview.previewUrl)) throw new Error(preview.notice || t('main.notAnImage'));
    return preview;
  }
  async previewInlineImageThumbnail(id: string, path: string, document?: string) {
    const request = this.context(id);
    // No grants or dialogs for automatic loads, even after an explicit outside-file preview (a document's own images aside).
    const authorize = document === undefined ? undefined : await this.documentImages(request, document);
    const preview = await this.artifacts.thumbnail(request.workspace, path, false, authorize);
    request.check();
    return preview;
  }
  /** A file the conversation attached by path (taken from the transcript, never from the renderer):
   * thumbnailed even outside the folder, still without grants or dialogs. */
  async attachmentThumbnail(id: string, path: string) {
    const request = this.context(id);
    const preview = await this.artifacts.thumbnail(request.workspace, path, true);
    request.check();
    return preview;
  }
  async download(id: string, path: string, options?: DownloadOptions) {
    const request = this.context(id);
    const mode = options?.mode === 'saveAs' ? 'saveAs' : 'open';
    if (!this.downloads) {
      const source = await this.artifacts.prepareDownload(request.workspace, path, request.authorize);
      request.remember('file');
      const destination = await this.dialogs.saveAs(source.name);
      if (!destination) return false;
      request.check();
      await source.saveTo(destination);
      return true;
    }
    const hintName = posix.basename(path) || 'download';
    return this.downloads.run(hintName, mode, async () => {
      const source = await this.artifacts.prepareDownload(request.workspace, path, request.authorize);
      request.remember('file');
      return {
        name: source.name,
        totalBytes: source.size,
        write: async (destination, hooks) => {
          request.check();
          await source.saveTo(destination, hooks);
        },
      };
    });
  }
  async openExternal(id: string, path: string) {
    const request = this.context(id);
    if (request.workspace.kind !== 'local') throw new Error(t('main.openLocalItemOnly'));
    const target = await this.artifacts.locate(request.workspace, path);
    request.check();
    if (target.external) await request.authorize(target.absolute);
    await stat(target.absolute).catch(() => { throw new Error(t('artifacts.pathMissing')); });
    request.check();
    if (!this.dialogs.openFile) throw new Error(t('main.openLocalItemOnly'));
    await this.dialogs.openFile(target.absolute);
  }
  async reveal(id: string, path: string) {
    const request = this.context(id);
    if (request.workspace.kind !== 'local') throw new Error(t('main.revealLocalItemOnly'));
    const target = await this.artifacts.locate(request.workspace, path);
    request.check();
    if (target.external) await request.authorize(target.absolute);
    await stat(target.absolute).catch(() => { throw new Error(t('artifacts.pathMissing')); });
    request.check();
    if (!this.dialogs.reveal) throw new Error(t('main.revealLocalItemOnly'));
    await this.dialogs.reveal(target.absolute);
  }
  async openInVsCode(id: string, path: string, options: { kind?: 'file' | 'directory'; line?: number } = {}) {
    const request = this.context(id);
    if (!this.dialogs.openInVsCode) throw new Error(t('main.vsCodeNotFound'));
    const target = await this.artifacts.locate(request.workspace, path);
    request.check();
    if (target.external) await request.authorize(target.absolute);
    request.check();
    if (request.workspace.kind === 'local') {
      const info = await stat(target.absolute).catch(() => { throw new Error(t('artifacts.pathMissing')); });
      request.check();
      const kind = info.isDirectory() ? 'directory' : 'file';
      await this.dialogs.openInVsCode({ transport: 'local', kind, path: target.absolute, line: options.line });
      return;
    }
    if (!request.workspace.host) throw new Error(t('main.invalidSshMachine'));
    const kind = options.kind ?? (path === '.' ? 'directory' : 'file');
    await this.dialogs.openInVsCode({
      transport: 'ssh',
      host: request.workspace.host,
      port: request.workspace.port,
      kind,
      path: target.absolute,
    });
  }
}
