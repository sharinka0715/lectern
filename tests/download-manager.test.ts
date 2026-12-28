import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DownloadManager, uniqueDownloadPath } from '../src/main/download-manager';
import { isUnsafeAutoOpenFilename, safeDownloadFilename, type DownloadItem } from '../src/shared/downloads';

test('safeDownloadFilename and isUnsafeAutoOpenFilename protect against path traversal and auto-running scripts', () => {
  assert.equal(safeDownloadFilename('../../etc/passwd'), 'passwd');
  assert.equal(safeDownloadFilename('report:2026*.pptx '), 'report_2026_.pptx');
  assert.equal(safeDownloadFilename('...'), 'download');
  assert.equal(isUnsafeAutoOpenFilename('deploy.sh'), true);
  assert.equal(isUnsafeAutoOpenFilename('install.dmg'), true);
  assert.equal(isUnsafeAutoOpenFilename('run.COMMAND'), true);
  assert.equal(isUnsafeAutoOpenFilename('report.pptx'), false);
  assert.equal(isUnsafeAutoOpenFilename('paper.pdf'), false);
  assert.equal(isUnsafeAutoOpenFilename('data.xlsx'), false);
});

test('uniqueDownloadPath avoids overwriting existing files in Lectern downloads directory', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lectern-dl-unique-'));
  try {
    const first = await uniqueDownloadPath(dir, 'deck.pptx');
    assert.equal(path.basename(first), 'deck.pptx');
    await writeFile(first, 'v1');
    const second = await uniqueDownloadPath(dir, 'deck.pptx');
    assert.equal(path.basename(second), 'deck (1).pptx');
    await writeFile(second, 'v2');
    const third = await uniqueDownloadPath(dir, 'deck.pptx');
    assert.equal(path.basename(third), 'deck (2).pptx');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('DownloadManager streams progress, auto-opens safe files, reveals unsafe executables, and supports cancel & saveAs', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lectern-dl-mgr-'));
  try {
    let clock = 1_750_000_000_000;
    const snapshots: DownloadItem[][] = [];
    const opened: string[] = [];
    const revealed: string[] = [];
    let nextSaveAs: string | undefined;

    const mgr = new DownloadManager({
      defaultDir: () => dir,
      saveAs: async () => nextSaveAs,
      openFile: async p => { opened.push(p); },
      revealFile: p => { revealed.push(p); },
      openFolder: async () => {},
      broadcast: items => snapshots.push(items),
      now: () => clock,
    });

    // 1. Default 'open' mode: streams progress, writes to Lectern folder, and auto-opens safe document.
    const ok = await mgr.run('slides.pptx', 'open', async () => ({
      name: 'slides.pptx',
      totalBytes: 1000,
      write: async (dest, { onProgress }) => {
        clock += 200;
        onProgress(400);
        clock += 200;
        onProgress(1000);
        await writeFile(dest, 'pptx-bytes');
      },
    }));
    assert.equal(ok, true);
    assert.equal(opened.length, 1);
    assert.equal(path.basename(opened[0]), 'slides.pptx');
    assert.equal(await readFile(opened[0], 'utf8'), 'pptx-bytes');
    assert.ok(snapshots.some(s => s[0]?.status === 'downloading' && s[0]?.receivedBytes === 400));
    const latestDone = mgr.list()[0];
    assert.equal(latestDone.status, 'done');
    assert.equal(latestDone.autoOpen, true);
    assert.equal(latestDone.revealedInstead, undefined);

    // 2. Executable script in 'open' mode: saved cleanly but revealed instead of executed.
    const okSh = await mgr.run('run.sh', 'open', async () => ({
      name: 'run.sh',
      totalBytes: 12,
      write: async (dest, { onProgress }) => {
        onProgress(12);
        await writeFile(dest, '#!/bin/sh\n');
      },
    }));
    assert.equal(okSh, true);
    assert.equal(opened.length, 1, 'shell script must not be auto-opened');
    assert.equal(revealed.length, 1);
    assert.equal(mgr.list().find(i => i.name === 'run.sh')?.revealedInstead, true);

    // 3. saveAs cancelled dialog: quietly removed with no stuck row.
    const countBefore = mgr.list().length;
    nextSaveAs = undefined;
    const cancelledSave = await mgr.run('big.bin', 'saveAs', async () => ({
      name: 'big.bin',
      totalBytes: 500,
      write: async () => { throw new Error('should not write'); },
    }));
    assert.equal(cancelledSave, false);
    assert.equal(mgr.list().length, countBefore);

    // 4. Mid-transfer cancellation aborts AbortSignal cleanly and marks row cancelled.
    let abortObserved = false;
    const runPromise = mgr.run('huge.tar', 'open', async () => ({
      name: 'huge.tar',
      totalBytes: 10_000,
      write: (_dest, { signal, onProgress }) => new Promise((_res, rej) => {
        onProgress(2000);
        signal.addEventListener('abort', () => {
          abortObserved = true;
          rej(new Error('aborted'));
        });
      }),
    }));
    await new Promise(res => setTimeout(res, 10));
    const active = mgr.list().find(i => i.name === 'huge.tar');
    assert.ok(active && active.status === 'downloading');
    mgr.cancel(active.id);
    assert.equal(await runPromise, false);
    assert.equal(abortObserved, true);
    assert.equal(mgr.list().find(i => i.id === active.id)?.status, 'cancelled');

    // 5. Clear finished removes all non-active records.
    mgr.clearFinished();
    assert.equal(mgr.list().length, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
