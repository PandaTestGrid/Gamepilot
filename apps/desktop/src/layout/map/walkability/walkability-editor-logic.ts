import type { WalkabilityDraft, WalkabilityOperation, WalkabilityPoint, WalkabilityState } from '@/lib/rpc/nav-walkability';

export const EMPTY_WALKABILITY_DRAFT: WalkabilityDraft = { operations: [] };
export const WALKABILITY_COLORS: Record<WalkabilityState, string> = { 0: '#94a3b8', 1: '#ef7182', 2: '#49c5b6' };
export function nativePoint(clientX: number, clientY: number, bounds: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>, width: number, height: number): WalkabilityPoint {
  return {
    x: Math.max(0, Math.min(width - 1, Math.floor((clientX - bounds.left) / Math.max(1, bounds.width) * width))),
    y: Math.max(0, Math.min(height - 1, Math.floor((clientY - bounds.top) / Math.max(1, bounds.height) * height))),
  };
}
export function rectangleOperation(start: WalkabilityPoint, end: WalkabilityPoint, state: WalkabilityState): WalkabilityOperation {
  return { kind: 'rect', x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x) + 1, height: Math.abs(end.y - start.y) + 1, state, source: 'manual' };
}
export function draftLimit(draft: WalkabilityDraft): string | null {
  if (draft.operations.length > 256) return '单次最多 256 次操作；请先保存';
  const points = draft.operations.reduce((count, operation) => count + (operation.kind === 'rect' || operation.kind === 'filter' ? 0 : operation.points.length), 0);
  return points > 4096 ? '笔画点数已达上限；请先保存' : null;
}
