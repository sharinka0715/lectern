import type { DesktopAPI } from '../shared/types';
import type { UsageProgress, UsageReport } from '../shared/usage';

/** One subscription per open pane. A status-only update reuses the current buckets.
 * An older read still crossing IPC cannot undo a newer scan or its machine status. */
export function watchUsage(api: Pick<DesktopAPI, 'usageReport' | 'onUsageChanged'>,
  show: (report: UsageReport) => void, failed: (error: unknown) => void): () => void {
  let live = true, reading = false;
  let latest: UsageProgress | undefined, displayed: UsageReport | undefined;
  const read = async () => {
    if (reading) return;
    reading = true;
    try {
      while (live) {
        const requested = latest?.revision ?? 0;
        const report = await api.usageReport();
        if (!live) return;
        // Retry only for a newer notification that arrived while this request was pending.
        if (report.revision < requested) return;
        if (latest && latest.revision > report.revision) continue;
        displayed = latest?.revision === report.revision ? { ...report, machines: latest.machines } : report;
        show(displayed);
        break;
      }
    } catch (error) {
      if (live) failed(error);
    } finally {
      reading = false;
    }
  };
  const stop = api.onUsageChanged(progress => {
    if (!live || progress.revision < Math.max(latest?.revision ?? 0, displayed?.revision ?? 0)) return;
    latest = progress;
    if (displayed?.revision === progress.revision) {
      displayed = { ...displayed, machines: progress.machines };
      show(displayed);
    } else void read();
  });
  void read();
  return () => { live = false; stop(); };
}
