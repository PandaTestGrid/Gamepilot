/**
 * 地图画布的纯几何计算：适配窗口、以指针为中心缩放、指针坐标 ↔ 地图坐标、路点命中。
 *
 * 不碰 DOM，便于单测；`MapCanvas` 只负责把指针事件换算成这里的输入。
 */

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 8;
const FIT_PADDING = 24;

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** 相对「适应窗口」的缩放倍数与平移（容器像素）。 */
export interface MapView {
  readonly zoom: number;
  readonly panX: number;
  readonly panY: number;
}

/** 地图在容器里的实际矩形（容器像素）与每个地图像素对应的屏幕像素数。 */
export interface DisplayRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  /** 屏幕 1 地图像素 = scale 个容器像素。 */
  readonly scale: number;
}

export const INITIAL_VIEW: MapView = { zoom: 1, panX: 0, panY: 0 };

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function displayRect(viewport: Size, map: Size, view: MapView): DisplayRect {
  const fit =
    viewport.width > 0 && viewport.height > 0
      ? Math.min(
          Math.max(1, viewport.width - FIT_PADDING) / map.width,
          Math.max(1, viewport.height - FIT_PADDING) / map.height,
        )
      : 1;
  const scale = fit * view.zoom;
  const width = map.width * scale;
  const height = map.height * scale;
  return {
    left: (viewport.width - width) / 2 + view.panX,
    top: (viewport.height - height) / 2 + view.panY,
    width,
    height,
    scale,
  };
}

/** 以指针为中心缩放：指针下面的那个地图点缩放前后位置不变。 */
export function zoomAround(
  view: MapView,
  viewport: Size,
  map: Size,
  cursor: Point,
  factor: number,
): MapView {
  const current = displayRect(viewport, map, view);
  const fit = displayRect(viewport, map, INITIAL_VIEW).scale;
  const zoom = Math.min(Math.max(MAX_ZOOM, 1 / fit), Math.max(Math.min(MIN_ZOOM, 1 / fit), view.zoom * factor));
  const ratio = zoom / view.zoom;
  const width = current.width * ratio;
  const height = current.height * ratio;
  const left = cursor.x - (cursor.x - current.left) * ratio;
  const top = cursor.y - (cursor.y - current.top) * ratio;
  return {
    zoom,
    panX: left - (viewport.width - width) / 2,
    panY: top - (viewport.height - height) / 2,
  };
}

/** 容器坐标 → 地图坐标（不夹断，调用方自行判断是否在图内）。 */
export function viewportToMap(point: Point, rect: DisplayRect): Point {
  return {
    x: (point.x - rect.left) / rect.scale,
    y: (point.y - rect.top) / rect.scale,
  };
}

export function containsPoint(point: Point, map: Size): boolean {
  return point.x >= 0 && point.y >= 0 && point.x <= map.width && point.y <= map.height;
}

/** 在 `radius`（地图像素）内取最近的一个点；没有则 null。 */
export function hitNearest<T extends Point>(items: readonly T[], point: Point, radius: number): T | null {
  let best: T | null = null;
  let bestDistance = radius;
  for (const item of items) {
    const distance = Math.hypot(item.x - point.x, item.y - point.y);
    if (distance <= bestDistance) {
      best = item;
      bestDistance = distance;
    }
  }
  return best;
}
