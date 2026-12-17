/**
 * Pure zoom and pan geometry for the unified image lightbox (ImagePreviewDialog).
 * Coordinates live in viewport-centered space: pan = (0, 0) centers the image in the canvas.
 */

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface ViewerTransform {
  scale: number;
  pan: Point;
}

/** Comfortable breathing margin (px per side) when fitting an image into the lightbox canvas. */
export const FIT_PADDING_PX = 16;

/** Computes the scale that fits `image` inside `viewport` (minus optional padding). */
export function computeFitScale(image: Size, viewport: Size, padding = FIT_PADDING_PX): number {
  if (image.width <= 0 || image.height <= 0 || viewport.width <= 0 || viewport.height <= 0) return 1;
  const availW = Math.max(1, viewport.width - padding * 2);
  const availH = Math.max(1, viewport.height - padding * 2);
  return Math.min(availW / image.width, availH / image.height);
}

/** Dynamic zoom bounds so both tiny pixel art and huge high-res photos zoom comfortably. */
export function scaleBounds(fitScale: number): { min: number; max: number } {
  const safeFit = Number.isFinite(fitScale) && fitScale > 0 ? fitScale : 1;
  return {
    min: Math.min(0.1, safeFit * 0.25),
    max: Math.max(16, safeFit * 16),
  };
}

export function clampScale(scale: number, fitScale: number): number {
  const { min, max } = scaleBounds(fitScale);
  if (!Number.isFinite(scale) || scale <= 0) return fitScale;
  return Math.max(min, Math.min(max, scale));
}

/**
 * Keeps the image from being dragged completely out of sight: at least `keepVisible` px
 * (or half the image when smaller) stays inside the viewport along each axis.
 */
export function clampPan(pan: Point, image: Size, viewport: Size, scale: number): Point {
  if (image.width <= 0 || image.height <= 0 || viewport.width <= 0 || viewport.height <= 0) return { x: 0, y: 0 };
  const drawnW = image.width * scale;
  const drawnH = image.height * scale;
  const keepX = Math.min(64, drawnW * 0.5, viewport.width * 0.5);
  const keepY = Math.min(64, drawnH * 0.5, viewport.height * 0.5);
  const maxX = Math.max(0, (viewport.width + drawnW) * 0.5 - keepX);
  const maxY = Math.max(0, (viewport.height + drawnH) * 0.5 - keepY);
  return {
    x: Math.max(-maxX, Math.min(maxX, pan.x)),
    y: Math.max(-maxY, Math.min(maxY, pan.y)),
  };
}

/** Normalizes wheel delta across pixel, line, and page modes into pixels. */
export function wheelDeltaPx(delta: number, deltaMode: number, pageSize = 600): number {
  if (deltaMode === 1) return delta * 24;
  if (deltaMode === 2) return delta * pageSize;
  return delta;
}

/** Converts a Ctrl/Cmd+wheel or pinch deltaY (pixels) into a smooth multiplicative scale factor. */
export function wheelZoomFactor(deltaYPx: number): number {
  const clamped = Math.max(-240, Math.min(240, deltaYPx));
  return Math.exp(-clamped * 0.0028);
}

/**
 * Zooms to `targetScale` while keeping the image point under `anchor` (offset from viewport center)
 * stationary on screen, then clamps pan so the image stays reachable.
 */
export function zoomAtPoint(
  current: ViewerTransform,
  targetScale: number,
  anchor: Point,
  image: Size,
  viewport: Size,
  fitScale: number,
): ViewerTransform {
  const nextScale = clampScale(targetScale, fitScale);
  if (current.scale <= 0) return { scale: nextScale, pan: { x: 0, y: 0 } };
  const ratio = nextScale / current.scale;
  const nextPan = {
    x: anchor.x - (anchor.x - current.pan.x) * ratio,
    y: anchor.y - (anchor.y - current.pan.y) * ratio,
  };
  return {
    scale: nextScale,
    pan: clampPan(nextPan, image, viewport, nextScale),
  };
}

/** Stepped zoom for +/- buttons and keyboard shortcuts (25% steps). */
export function stepZoomScale(currentScale: number, direction: 1 | -1, fitScale: number): number {
  const factor = direction > 0 ? 1.25 : 1 / 1.25;
  return clampScale(currentScale * factor, fitScale);
}
