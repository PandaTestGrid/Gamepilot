import type { GroundSource } from '@/lib/rpc/nav-target';

const KEY = 'gamepilot.nav.groundSource.v1';
const SOURCES: readonly GroundSource[] = ['segmentation', 'geometry', 'fused'];

/** Geometry needs no segmentation model or configuration, so it works as soon as the feet are marked. */
export const DEFAULT_GROUND_SOURCE: GroundSource = 'geometry';

export function loadGroundSource(): GroundSource {
  try {
    const stored = localStorage.getItem(KEY);
    return SOURCES.find(source => source === stored) ?? DEFAULT_GROUND_SOURCE;
  } catch {
    return DEFAULT_GROUND_SOURCE;
  }
}

export function saveGroundSource(source: GroundSource): void {
  try {
    localStorage.setItem(KEY, source);
  } catch {
    // Storage can be unavailable; the choice then simply is not remembered.
  }
}
