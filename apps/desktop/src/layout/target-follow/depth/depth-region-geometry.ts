import type { AvoidanceConfig } from '@/lib/rpc/avoidance-types';

export const MIN_REGION_SPAN = .01;
export interface RegionPoint { x: number; y: number }
export type MaskCorner = 'tl' | 'tr' | 'bl' | 'br';
export type RegionAction = 'top' | 'bottom' | 'draw' | 'move' | MaskCorner;
export const clampRegion = (value: number, min = 0, max = 1) => Math.max(min, Math.min(max, value));

/** Match SVG xMidYMid meet, including either horizontal or vertical letterboxing. */
export function regionPointer(clientX: number, clientY: number, bounds: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>, width: number, height: number, clamp = false): RegionPoint | null {
  if (width <= 0 || height <= 0 || bounds.width <= 0 || bounds.height <= 0) return null;
  const scale = Math.min(bounds.width / width, bounds.height / height);
  const x = (clientX - bounds.left - (bounds.width - width * scale) / 2) / (width * scale);
  const y = (clientY - bounds.top - (bounds.height - height * scale) / 2) / (height * scale);
  if (!clamp && (x < 0 || x > 1 || y < 0 || y > 1)) return null;
  return { x: clampRegion(x), y: clampRegion(y) };
}

function drawnAxis(start: number, end: number): [number, number] {
  const low = clampRegion(Math.min(start, end), 0, 1 - MIN_REGION_SPAN);
  return [low, clampRegion(Math.max(start, end), low + MIN_REGION_SPAN, 1)];
}

export function editDepthRegion(config: AvoidanceConfig, action: RegionAction, start: RegionPoint, point: RegionPoint): AvoidanceConfig {
  const next = { ...config };
  if (action === 'top') next.roiTop = clampRegion(point.y, 0, config.roiBottom - MIN_REGION_SPAN);
  else if (action === 'bottom') next.roiBottom = clampRegion(point.y, config.roiTop + MIN_REGION_SPAN, 1);
  else if (action === 'draw') {
    [next.maskLeft, next.maskRight] = drawnAxis(start.x, point.x);
    [next.maskTop, next.maskBottom] = drawnAxis(start.y, point.y);
    next.maskEnabled = true;
  } else if (action === 'move') {
    const dx = clampRegion(point.x - start.x, -config.maskLeft, 1 - config.maskRight);
    const dy = clampRegion(point.y - start.y, -config.maskTop, 1 - config.maskBottom);
    next.maskLeft += dx; next.maskRight += dx; next.maskTop += dy; next.maskBottom += dy;
  } else {
    if (action.endsWith('l')) next.maskLeft = clampRegion(point.x, 0, config.maskRight - MIN_REGION_SPAN);
    else next.maskRight = clampRegion(point.x, config.maskLeft + MIN_REGION_SPAN, 1);
    if (action.startsWith('t')) next.maskTop = clampRegion(point.y, 0, config.maskBottom - MIN_REGION_SPAN);
    else next.maskBottom = clampRegion(point.y, config.maskTop + MIN_REGION_SPAN, 1);
  }
  for (const key of ['roiTop', 'roiBottom', 'maskLeft', 'maskRight', 'maskTop', 'maskBottom'] as const) next[key] = Number(next[key].toFixed(2));
  return next;
}
