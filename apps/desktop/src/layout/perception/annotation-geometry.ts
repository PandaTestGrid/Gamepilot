import type { PerceptionPoint } from '@/lib/rpc/nav-perception';

export type Point = PerceptionPoint;
export interface AnnotationView { zoom: number; pan: Point }
export interface SurfaceRect { left: number; top: number; width: number; height: number }
export const INITIAL_VIEW: AnnotationView = { zoom: 1, pan: [0, 0] };
const EPSILON = 1e-9;
export const clamp = (value: number, min = 0, max = 1): number => Math.min(max, Math.max(min, value));
export function imagePoint(client: Point, rect: SurfaceRect, width: number, height: number, view: AnnotationView, bounded = false): Point | null {
  const scale = Math.min(rect.width / width, rect.height / height);
  if (!Number.isFinite(scale) || scale <= 0) return null;
  const x = ((client[0] - rect.left - (rect.width - width * scale) / 2) / scale - view.pan[0]) / view.zoom / width;
  const y = ((client[1] - rect.top - (rect.height - height * scale) / 2) / scale - view.pan[1]) / view.zoom / height;
  if (!bounded && (x < 0 || y < 0 || x > 1 || y > 1)) return null;
  return [clamp(x), clamp(y)];
}
export function zoomAt(client: Point, rect: SurfaceRect, width: number, height: number, view: AnnotationView, factor: number): AnnotationView {
  const scale = Math.min(rect.width / width, rect.height / height);
  if (!Number.isFinite(scale) || scale <= 0) return view;
  const local: Point = [(client[0] - rect.left - (rect.width - width * scale) / 2) / scale, (client[1] - rect.top - (rect.height - height * scale) / 2) / scale];
  const zoom = clamp(view.zoom * factor, 0.25, 16);
  return { zoom, pan: [local[0] - (local[0] - view.pan[0]) * zoom / view.zoom, local[1] - (local[1] - view.pan[1]) * zoom / view.zoom] };
}
export function rectangle(a: Point, b: Point): Point[] {
  const left = Math.min(a[0], b[0]); const right = Math.max(a[0], b[0]);
  const top = Math.min(a[1], b[1]); const bottom = Math.max(a[1], b[1]);
  return [[left, top], [right, top], [right, bottom], [left, bottom]];
}
const cross = (a: Point, b: Point, c: Point): number => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
function onSegment(a: Point, b: Point, p: Point): boolean {
  return Math.abs(cross(a, b, p)) < EPSILON && p[0] >= Math.min(a[0], b[0]) - EPSILON && p[0] <= Math.max(a[0], b[0]) + EPSILON && p[1] >= Math.min(a[1], b[1]) - EPSILON && p[1] <= Math.max(a[1], b[1]) + EPSILON;
}
function intersects(a: Point, b: Point, c: Point, d: Point): boolean {
  return (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) || onSegment(a, b, c) || onSegment(a, b, d) || onSegment(c, d, a) || onSegment(c, d, b);
}
export function selfIntersects(points: readonly Point[], closed = true): boolean {
  const edges = closed ? points.length : points.length - 1;
  for (let i = 0; i < edges; i++) for (let j = i + 1; j < edges; j++) {
    if (j === i + 1 || (closed && i === 0 && j === edges - 1)) continue;
    if (intersects(points[i]!, points[(i + 1) % points.length]!, points[j]!, points[(j + 1) % points.length]!)) return true;
  }
  return false;
}
export function polygonError(points: readonly Point[], width: number, height: number): string | null {
  width = Math.max(0, width - 1); height = Math.max(0, height - 1);
  if (points.length < 3) return '至少需要三个顶点';
  if (points.length > 128) return '顶点不能超过128个';
  if (points.some(p => p.some(v => !Number.isFinite(v) || v < 0 || v > 1))) return '目标超出图像范围';
  if (points.some((p, i) => Math.hypot((p[0] - points[(i + 1) % points.length]![0]) * width, (p[1] - points[(i + 1) % points.length]![1]) * height) < 1)) return '相邻顶点过近';
  if (selfIntersects(points)) return '多边形不能自交';
  const area = Math.abs(points.reduce((sum, p, i) => { const next = points[(i + 1) % points.length]!; return sum + p[0] * next[1] - next[0] * p[1]; }, 0)) * width * height / 2;
  const spanX = (Math.max(...points.map(p => p[0])) - Math.min(...points.map(p => p[0]))) * width;
  const spanY = (Math.max(...points.map(p => p[1])) - Math.min(...points.map(p => p[1]))) * height;
  return area < 16 || spanX < 2 || spanY < 2 ? '目标区域过小，请重新圈定' : null;
}
export function containsPoint(points: readonly Point[], p: Point): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i]!; const b = points[j]!;
    if (onSegment(a, b, p)) return true;
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}
export function directionError(polygon: readonly Point[], center: Point | null, tip: Point | null, width: number, height: number): string | null {
  width = Math.max(0, width - 1); height = Math.max(0, height - 1);
  if (!center || !tip) return '请标注中心和前向';
  if ([...center, ...tip].some(v => !Number.isFinite(v) || v < 0 || v > 1)) return '方向端点超出图像范围';
  if (!containsPoint(polygon, center)) return '中心必须位于目标内';
  if (Math.hypot((tip[0] - center[0]) * width, (tip[1] - center[1]) * height) < 2) return '方向线过短，请拖远前向端点';
  return null;
}
