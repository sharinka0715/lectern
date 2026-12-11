/** Translucent, blurred floating panels: `:root[data-glass="on"]` in styles.css, set by renderer/theme/runtime.ts. */

/** Settings › Appearance › Transparency. Automatic: wherever the GPU composites. */
export type GlassPreference = 'auto' | 'off';
export const glassPreferenceOf = (value: unknown): GlassPreference => value === 'off' ? 'off' : 'auto';

/** What the environment says regardless of the GPU (AppInfo.glass): LECTERN_GLASS=1 turns glass on to test it; automated
 * runs (silent windows) never have it, so their pictures stay the same on every machine. */
export type GlassOverride = 'forced' | 'never';
export function glassOverride(env: Record<string, string | undefined>, automated: boolean): GlassOverride | undefined {
  if (env.LECTERN_GLASS === '1') return 'forced';
  return automated ? 'never' : undefined;
}

/** `app.getGPUFeatureStatus().gpu_compositing`: "enabled" (or a forced "enabled_…"), else software or unavailable. */
export const gpuCompositingEnabled = (status: { gpu_compositing?: string } | undefined) =>
  typeof status?.gpu_compositing === 'string' && status.gpu_compositing.startsWith('enabled');

/** Solid until the main process has answered (`environment` undefined): the first frame is never glass. The system's
 * "reduce transparency" is a media query in the stylesheet. */
export function glassEnabled(preference: GlassPreference, environment?: { gpuCompositing: boolean; glass?: GlassOverride }): boolean {
  if (preference === 'off' || !environment) return false;
  if (environment.glass) return environment.glass === 'forced';
  return environment.gpuCompositing;
}
