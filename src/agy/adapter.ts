// Antigravity CLI's screen for the controller (backend/cli-screen.ts): what AgyBackend.readSession read of agy's own
// layout (screen.ts) and status line (status-line.ts), as ReadResult.cli.
import type { CliScreenAdapter } from '../backend/cli-screen';
import type { ReadResult } from '../backend';
import type { AgyRead } from './backend';
import { agyPermissionScreen, agyPreview, agyScreenStatus } from './screen';
import { agyExecutionMode } from './status-line';

export const agyScreenAdapter: CliScreenAdapter<AgyRead> = {
  status: read => agyScreenStatus(read.screen),
  // Full access is a launch flag: the status line says nothing of it.
  executionMode: read => agyExecutionMode(read.status, read.launch?.bypass, read.screen),
  preview: (read, userText) => agyPreview(read.screen, read.lastTurn, userText),
  busy: read => !!read.screen.busy,
  composerEmpty: read => !!read.screen.composer?.empty,
  dialog: read => read.screen.dialog ? agyPermissionScreen(read.screen.dialog) : undefined,
  settingsReady: read => !!read.screen.composer?.empty && !read.screen.busy && !read.screen.dialog,
  queued: read => read.screen.queued,
  tasks: read => read.screen.tasks ?? 0,
  subagents: read => read.screen.subagents ?? 0,
  display: read => read.display,
  // Its busy row and queue, and a prompt a rewind put back while agy's box still holds it (folded or wrapped there);
  // other text in agy's box keeps Lectern from sending over it.
  turnControls: (read, memory, controls) => {
    const box = read.screen.composer, flat = (text: string) => text.replace(/\s+/gu, '');
    const restoredDraft = memory?.restoredDraft && box && !box.empty && !read.screen.busy && (box.folded || flat(box.text) === flat(memory.restoredDraft)) ? memory.restoredDraft : undefined;
    return { ...controls, ...(restoredDraft && { restoredDraft }), draftOccupied: !!box && !box.empty && !restoredDraft && !read.screen.busy,
      ...(read.screen.queueSending && controls.queued.length && { queueSending: true }) };
  },
};

/** What AgyBackend.readSession read of agy's screen (tests, and what reads agy's own fields). */
export const agyRead = (result: Pick<ReadResult, 'cli'>): AgyRead | undefined => result.cli?.kind === 'agy' ? result.cli.read : undefined;
