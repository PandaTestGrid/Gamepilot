import { containsPoint, polygonError, type Point } from './annotation-geometry';

/** Uniform-area polygon centroid, independent of vertex density and winding. */
export function polygonCentroid(polygon: readonly Point[]): Point | null {
  let area = 0, x = 0, y = 0;
  polygon.forEach((point, index) => {
    const next = polygon[(index + 1) % polygon.length]!;
    const cross = point[0] * next[1] - next[0] * point[1];
    area += cross; x += (point[0] + next[0]) * cross; y += (point[1] + next[1]) * cross;
  });
  return Math.abs(area) < 1e-12 ? null : [x / (3 * area), y / (3 * area)];
}
export interface ArrowReferenceDirection { readonly center: Point; readonly tip: Point }
/** Backend tip encodes heading, not the user-picked apex. Translate tail→apex to the centroid. */
export function arrowReferenceDirection(polygon: readonly Point[], tail: Point | null, apex: Point | null, width: number, height: number): ArrowReferenceDirection {
  const invalidPolygon = polygonError(polygon, width, height);
  if (invalidPolygon) throw new Error(invalidPolygon);
  if (!tail || !apex) throw new Error('请从尾部拖向顶点');
  if ([...tail, ...apex].some(value => !Number.isFinite(value) || value < 0 || value > 1)) throw new Error('方向端点超出图像范围');
  if (!containsPoint(polygon, tail)) throw new Error('尾部必须位于目标内');
  const center = polygonCentroid(polygon);
  if (!center || !containsPoint(polygon, center)) throw new Error('自动中心不在目标内，请重新圈定箭头');
  const dx = apex[0] - tail[0], dy = apex[1] - tail[1];
  if (Math.hypot(dx * (width - 1), dy * (height - 1)) < 2) throw new Error('方向线过短，请拖远顶点');
  let factor = 1;
  if (dx > 0) factor = Math.min(factor, (1 - center[0]) / dx);
  if (dx < 0) factor = Math.min(factor, -center[0] / dx);
  if (dy > 0) factor = Math.min(factor, (1 - center[1]) / dy);
  if (dy < 0) factor = Math.min(factor, -center[1] / dy);
  const tip: Point = [center[0] + dx * factor, center[1] + dy * factor];
  if (Math.hypot((tip[0] - center[0]) * (width - 1), (tip[1] - center[1]) * (height - 1)) < 2) throw new Error('中心到图像边缘过近，请重新标注方向');
  return { center, tip };
}
