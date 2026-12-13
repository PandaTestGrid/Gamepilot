import type { Box, RegionId } from './sdk';
export interface Point {
  x: number;
  y: number;
}
export type Handle = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';
export const handles: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
export function handlePoint(box: Box, handle: Handle): Point {
  return {
    x: handle.includes('w') ? box.x : handle.includes('e') ? box.x + box.width : box.x + box.width / 2,
    y: handle.includes('n') ? box.y : handle.includes('s') ? box.y + box.height : box.y + box.height / 2,
  };
}
export function regionHit(
  regions: Partial<Record<RegionId, Box>>,
  selected: RegionId | null,
  point: Point,
  tolerance: Point,
): { id: RegionId; handle: Handle | null } | null {
  const ids = (Object.keys(regions) as RegionId[]).reverse();
  if (selected && ids.includes(selected)) {
    ids.splice(ids.indexOf(selected), 1);
    ids.unshift(selected);
  }
  for (const id of ids) {
    const box = regions[id]!;
    for (const handle of handles) {
      const at = handlePoint(box, handle);
      if (Math.abs(at.x - point.x) <= tolerance.x && Math.abs(at.y - point.y) <= tolerance.y)
        return { id, handle };
    }
    if (point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height)
      return { id, handle: null };
  }
  return null;
}
export function moveRegion(box: Box, delta: Point): Box {
  return {
    ...box,
    x: clamp(box.x + delta.x, 0, 1 - box.width),
    y: clamp(box.y + delta.y, 0, 1 - box.height),
  };
}
export function resizeRegion(box: Box, handle: Handle, point: Point, min: Point): Box {
  min = { x: Math.min(min.x, box.width), y: Math.min(min.y, box.height) };
  let left = box.x,
    right = box.x + box.width,
    top = box.y,
    bottom = box.y + box.height;
  if (handle.includes('w')) left = clamp(point.x, 0, right - min.x);
  if (handle.includes('e')) right = clamp(point.x, left + min.x, 1);
  if (handle.includes('n')) top = clamp(point.y, 0, bottom - min.y);
  if (handle.includes('s')) bottom = clamp(point.y, top + min.y, 1);
  return { x: left, y: top, width: right - left, height: bottom - top };
}
export function createRegion(start: Point, end: Point): Box {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  };
}
export function handleCursor(handle: Handle | null): string {
  if (!handle) return 'move';
  return `${handle}-resize`;
}
