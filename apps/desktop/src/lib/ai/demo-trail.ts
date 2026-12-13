/**
 * 把每帧的输入方向积分成一条 2D 轨迹（航位推算）。
 *
 * **这不是游戏真实坐标**：只有「当前推了哪个方向」，没有位置反馈，
 * 所以撞墙、被击退、转镜头都会造成偏差。它只用来直观回看走位方向。
 */
export interface TrailVector {
  readonly dx: number;
  readonly dy: number;
  /** 该帧的镜头累计偏航（弧度，近似）；缺省表示沿用上一帧。 */
  readonly yaw?: number;
}

export interface TrailPoint {
  readonly x: number;
  readonly y: number;
}

/** 每帧移动的距离（与输入向量长度无关：推满=1 格）。 */
const STEP = 1;

/** 输入向量序列 → 轨迹点（含原点）。 */
export function integrateTrail(vectors: readonly TrailVector[], step = STEP): TrailPoint[] {
  const points: TrailPoint[] = [{ x: 0, y: 0 }];
  let x = 0;
  let y = 0;
  let heading = 0;
  for (const vector of vectors) {
    // 镜头转了，世界方向也跟着转：把「前」转回世界坐标再累加。
    heading = vector.yaw ?? heading;
    const cos = Math.cos(heading);
    const sin = Math.sin(heading);
    const worldX = vector.dx * cos - vector.dy * sin;
    const worldY = vector.dx * sin + vector.dy * cos;
    const length = Math.hypot(worldX, worldY);
    if (!length) {
      // 松手时原地不动，但仍记一个点，便于看出停顿
      points.push({ x, y });
      continue;
    }
    x += (worldX / length) * step;
    y += (worldY / length) * step;
    points.push({ x, y });
  }
  return points;
}

/** 轨迹点 → SVG 坐标：等比缩放并留边，y 轴翻成屏幕方向（上负下正）。 */
export function fitTrail(
  points: readonly TrailPoint[],
  width: number,
  height: number,
  padding = 6,
): { readonly points: readonly TrailPoint[]; readonly viewBox: string } {
  if (points.length === 0) return { points: [], viewBox: `0 0 ${width} ${height}` };
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    maxX = Math.max(maxX, point.x);
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  const spanX = Math.max(maxX - minX, 1e-6);
  const spanY = Math.max(maxY - minY, 1e-6);
  const scale = Math.min((width - padding * 2) / spanX, (height - padding * 2) / spanY);
  const offsetX = (width - spanX * scale) / 2;
  const offsetY = (height - spanY * scale) / 2;
  return {
    points: points.map((point) => ({
      x: offsetX + (point.x - minX) * scale,
      y: offsetY + (point.y - minY) * scale,
    })),
    viewBox: `0 0 ${width} ${height}`,
  };
}
