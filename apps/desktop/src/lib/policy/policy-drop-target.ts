/**
 * 拖拽换父的落点判定：拖拽中「节点中心」落在哪个目标卡内，才算要换父。
 *
 * 不用矩形相交（`getIntersectingNodes`）直接当落点：自由摆放时两张卡经常只是边缘
 * 碰到，相交就换父会误改结构；要求中心进入目标卡才高亮/生效，普通挪位置不会触发。
 */

export interface PolicyDropRect {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PolicyDropPoint {
  readonly x: number;
  readonly y: number;
}

function contains(rect: PolicyDropRect, point: PolicyDropPoint, tolerance: number): boolean {
  return (
    point.x >= rect.x - tolerance &&
    point.x <= rect.x + rect.width + tolerance &&
    point.y >= rect.y - tolerance &&
    point.y <= rect.y + rect.height + tolerance
  );
}

function distanceToCenter(rect: PolicyDropRect, point: PolicyDropPoint): number {
  const dx = point.x - (rect.x + rect.width / 2);
  const dy = point.y - (rect.y + rect.height / 2);
  return dx * dx + dy * dy;
}

/**
 * 返回命中目标 id：在包含 `point` 的矩形里取离它中心最近的一个。
 * 没有命中返回 null。`tolerance` 给卡片边缘一点余量（像素）。
 */
export function policyDropTargetId(
  point: PolicyDropPoint,
  rects: readonly PolicyDropRect[],
  tolerance = 0,
): string | null {
  let bestId: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const rect of rects) {
    if (!contains(rect, point, tolerance)) {
      continue;
    }
    const distance = distanceToCenter(rect, point);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestId = rect.id;
    }
  }
  return bestId;
}
