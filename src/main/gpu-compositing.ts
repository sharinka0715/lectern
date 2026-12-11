import { app } from 'electron';
import { gpuCompositingEnabled } from '../shared/glass';

/** Whether Chromium composites on the GPU, for the glass material (AppInfo.gpuCompositing). False until the GPU process
 * has reported: before that the status can still say "enabled" on a machine whose GPU turns out to be blocklisted, and
 * glass must never be taken back after showing. A GPU process that goes away makes it false again until the next report
 * (after a few crashes Chromium falls back to software compositing). `publish` gets each change. */
export function watchGpuCompositing(publish: (enabled: boolean) => void): () => boolean {
  let current = false;
  const update = (enabled: boolean) => {
    if (enabled === current) return;
    current = enabled;
    publish(enabled);
  };
  const confirm = () => update(gpuCompositingEnabled(app.getGPUFeatureStatus()));
  // 'basic' resolves once the GPU process has sent its information.
  void app.getGPUInfo('basic').then(confirm, () => {});
  app.on('gpu-info-update', confirm);
  app.on('child-process-gone', (_event, details) => { if (details.type === 'GPU') update(false); });
  return () => current;
}
