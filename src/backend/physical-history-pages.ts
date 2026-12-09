import { createHash } from 'node:crypto';
import { t } from '../shared/i18n';
import type { Workspace } from '../shared/types';
import { physicalStamp, type PhysicalSession } from './physical-history';
import { historyRevisionGuard, TranscriptPages, type HistoryCursor } from './transcript-pages';
import type { Transport } from './transport';

const stale = () => t('backend.physicalHistoryChanged');

/** Only the backwards cursor uses logical coordinates. Its inode/size/guard
 * still refer to the open tip. A change to ANY frozen prefix invalidates the
 * layout; simple forward appends at the tip do not move earlier offsets. */
export class PhysicalHistoryPages {
  readonly key: string;
  readonly prefixBytes: number;
  constructor(readonly source: PhysicalSession) {
    this.key = createHash('sha256').update(JSON.stringify([source.file.path,source.file.inode,
      ...source.previous.map(({file,end}) => [file.path,file.stamp,end])])).digest('hex');
    this.prefixBytes = source.previous.reduce((n,part) => n+part.end,0);
  }

  matchesTip(window: {inode:string; size:number; stamp?:string}) {
    const tip = this.source.file;
    return window.inode === tip.inode && window.size === tip.size && window.stamp === physicalStamp(tip);
  }
  cursor(physical: HistoryCursor | undefined, window: { inode: string; size: number; stamp?:string; guard?:string }) {
    if (!this.matchesTip(window)) throw new Error(stale());
    const before = this.prefixBytes + (physical?.before ?? 0);
    if (!before) return;
    return {layout:this.key, before, inode:window.inode, size:window.size, guard:window.guard};
  }

  async older(t:Transport,w:Workspace,cursor:HistoryCursor,sizeMiB?:number) {
    if (cursor.layout !== this.key || !Number.isSafeInteger(cursor.before) || cursor.before <= 0 ||
      !Number.isSafeInteger(cursor.size) || cursor.before > this.prefixBytes+cursor.size || cursor.inode !== this.source.file.inode) throw new Error(stale());
    let base = 0;
    // Check ALL sealed members on the target on the same request. In
    // particular a predecessor resumed after discovery no longer owns this
    // edge. Never switch to its new bytes using a stale cut or logical cursor.
    const guards = this.source.previous.map(({file}) => historyRevisionGuard(file.path,
      {inode:file.inode,size:file.size,before:file.size,frozenStamp:physicalStamp(file)})).join('');
    for (const {file,end} of [...this.source.previous,{file:this.source.file,end:cursor.size}]) {
      if (cursor.before > base + end) { base += end; continue; }
      const tip = file === this.source.file;
      const local: HistoryCursor = {before:cursor.before-base, inode:file.inode, size:tip ? cursor.size : file.size,
        ...(tip ? {guard:cursor.guard} : {frozenStamp:physicalStamp(file)})};
      const moreGuards = tip ? '' : historyRevisionGuard(this.source.file.path,cursor);
      const page = await new TranscriptPages(t,w,file.id,[file.path],guards+moreGuards).older(local,sizeMiB);
      const before = base+(page.olderCursor?.before??0);
      return {...page, sourceSessionId: tip ? undefined : file.id, olderCursor: before ? {...cursor,before} : undefined};
    }
    throw new Error(stale());
  }

  /** The turns before `cursor` in logical offsets: from the segment it is in back through the sealed ones,
   * each continuing the walk where the later one left its bytes (`missing`). */
  async turnIndex(t: Transport, w: Workspace, cursor: HistoryCursor, tip: string) {
    if (cursor.layout !== this.key || !Number.isSafeInteger(cursor.before) || cursor.before <= 0 ||
      !Number.isSafeInteger(cursor.size) || cursor.before > this.prefixBytes+cursor.size || cursor.inode !== this.source.file.inode) throw new Error(stale());
    const guards = this.source.previous.map(({file}) => historyRevisionGuard(file.path,
      {inode:file.inode,size:file.size,before:file.size,frozenStamp:physicalStamp(file)})).join('');
    const parts = [...this.source.previous,{file:this.source.file,end:cursor.size}];
    const bases: number[] = [];
    parts.reduce((base, part) => { bases.push(base); return base + part.end; }, 0);
    let index = parts.findIndex((part, i) => cursor.before <= bases[i] + part.end), next: string | undefined = tip;
    const entries: Awaited<ReturnType<TranscriptPages['turnIndex']>>['entries'] = [];
    let compaction: Awaited<ReturnType<TranscriptPages['turnIndex']>>['compaction'];
    for (; index >= 0 && next; index--) {
      const {file,end} = parts[index], tipFile = file === this.source.file, before = Math.min(end, cursor.before - bases[index]);
      if (before <= 0) continue;
      const local: HistoryCursor = {before, inode:file.inode, size:tipFile ? cursor.size : file.size,
        ...(tipFile ? {guard:cursor.guard} : {frozenStamp:physicalStamp(file)})};
      const moreGuards = tipFile ? '' : historyRevisionGuard(this.source.file.path,cursor);
      const found = await new TranscriptPages(t,w,file.id,[file.path],guards+moreGuards).turnIndex(local,next,bases[index]);
      entries.unshift(...found.entries);
      compaction = found.compaction;
      next = found.missing;
    }
    // Back to a compaction in some segment (the walk stops there), or to the start of the oldest one.
    return { entries, ...(compaction && { compaction }) };
  }
}
