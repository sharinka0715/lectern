import type { Workspace } from '../shared/types';

/** tmux numbers start at %0 on each server. PIDs can coincide on two hosts
 * and a pane may be reused by a different CLI process. Only use this key for
 * in-memory state, never as a tmux target. */
export function paneScope(workspace: Pick<Workspace, 'id'>, pane: { id: string; pid: number }) {
  return workspace.id + '\0' + pane.id + '\0' + pane.pid;
}

/** Bounded per-process observations. A pane may disappear outside Lectern,
 * so closing a tab cannot be the only point at which an entry is removed. */
export class PaneCache<T> extends Map<string, T> {
  override set(key: string, value: T): this {
    this.delete(key);
    if (this.size >= 64) this.delete(this.keys().next().value!);
    return super.set(key, value);
  }
}
