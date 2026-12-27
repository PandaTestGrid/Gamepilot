/** Remembered pixel width for dock panels that must ignore window resizes and unrelated layout changes. */

export interface RectLike {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

export const PINNED_MIN_WIDTH = 180;
export const PINNED_MAX_WIDTH = 640;
const ADJACENT_TOLERANCE = 3;

export function clampPinnedWidth(value: number): number {
  if (!Number.isFinite(value)) return PINNED_MIN_WIDTH;
  return Math.round(Math.max(PINNED_MIN_WIDTH, Math.min(PINNED_MAX_WIDTH, value)));
}

function storageKeyFor(storageKey: string, panelId: string): string {
  return `${storageKey}:pinned-width:${panelId}`;
}

export function readPinnedWidth(
  storage: Pick<Storage, 'getItem'>,
  storageKey: string,
  panelId: string,
  fallback: number,
): number {
  try {
    const raw = storage.getItem(storageKeyFor(storageKey, panelId));
    const parsed = raw === null ? Number.NaN : Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) return clampPinnedWidth(parsed);
  } catch {
    // Storage may be unavailable; fall back to the declared width.
  }
  return clampPinnedWidth(fallback);
}

export function writePinnedWidth(
  storage: Pick<Storage, 'setItem'>,
  storageKey: string,
  panelId: string,
  width: number,
): void {
  try {
    storage.setItem(storageKeyFor(storageKey, panelId), String(clampPinnedWidth(width)));
  } catch {
    // Optional persistence only.
  }
}

export function clearPinnedWidth(
  storage: Pick<Storage, 'removeItem'>,
  storageKey: string,
  panelId: string,
): void {
  try {
    storage.removeItem(storageKeyFor(storageKey, panelId));
  } catch {
    // Optional persistence only.
  }
}

/** Whether a sash sits on one of the panel group's edges (vertical sash for columns, horizontal for rows). */
export function isSashAdjacentToGroup(sash: RectLike, group: RectLike): boolean {
  if (sash.width < sash.height) {
    return (
      (group.left >= sash.left - ADJACENT_TOLERANCE && group.left <= sash.right + ADJACENT_TOLERANCE) ||
      (group.right >= sash.left - ADJACENT_TOLERANCE && group.right <= sash.right + ADJACENT_TOLERANCE)
    );
  }
  return (
    (group.top >= sash.top - ADJACENT_TOLERANCE && group.top <= sash.bottom + ADJACENT_TOLERANCE) ||
    (group.bottom >= sash.top - ADJACENT_TOLERANCE && group.bottom <= sash.bottom + ADJACENT_TOLERANCE)
  );
}
