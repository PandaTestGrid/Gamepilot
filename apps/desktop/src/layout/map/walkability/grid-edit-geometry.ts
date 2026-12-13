import type { WalkabilityPoint, WalkabilityState, WalkabilityOperation } from '@/lib/rpc/nav-walkability';

export function gridRectangle(start: WalkabilityPoint, end: WalkabilityPoint, state: WalkabilityState, cellSize: number, width: number, height: number): WalkabilityOperation {
  const x = Math.floor(Math.min(start.x, end.x) / cellSize) * cellSize;
  const y = Math.floor(Math.min(start.y, end.y) / cellSize) * cellSize;
  const right = Math.min(width, (Math.floor(Math.max(start.x, end.x) / cellSize) + 1) * cellSize);
  const bottom = Math.min(height, (Math.floor(Math.max(start.y, end.y) / cellSize) + 1) * cellSize);
  return { kind: 'rect', x, y, width: right-x, height: bottom-y, state, source: 'manual' };
}

export function zoomAt(zoom: number, next: number, pan: WalkabilityPoint, cursor: WalkabilityPoint): WalkabilityPoint {
  const ratio = next / zoom;
  return { x: cursor.x - (cursor.x-pan.x)*ratio, y: cursor.y - (cursor.y-pan.y)*ratio };
}
