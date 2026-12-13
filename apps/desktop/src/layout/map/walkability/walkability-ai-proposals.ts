/** Review-only geometry in the supplied region image, never map/world coordinates. */
export interface WalkabilityAiPolygon {
  readonly state: 'walkable' | 'blocked' | 'unknown';
  /** Absolute pixels, top-left origin; x in [0,width], y in [0,height], NOT normalized. */
  readonly points: [number, number][];
}

export const WALKABILITY_AI_MAX_RESPONSE = 262_144;
export const WALKABILITY_AI_MAX_SIDE = 1600;

export function validateWalkabilityImageSize(width: number, height: number): void {
  if (![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= WALKABILITY_AI_MAX_SIDE)) {
    throw new Error('区域图片宽高必须为 1–1600 像素，请先裁剪或缩小');
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Strict schema, finite in-bounds coordinates and positive area; never clamp invalid output. */
export function parseWalkabilityProposals(content: string, width: number, height: number): WalkabilityAiPolygon[] {
  validateWalkabilityImageSize(width, height);
  if (content.length > WALKABILITY_AI_MAX_RESPONSE) throw new Error('AI 结果过大，请缩小区域');
  let parsed: unknown;
  try { parsed = JSON.parse(content) as unknown; } catch { throw new Error('AI 未返回有效 JSON，请使用支持图像的模型重试'); }
  if (!record(parsed) || Object.keys(parsed).length !== 1 || !Array.isArray(parsed.polygons)) {
    throw new Error('AI 结果格式错误：需要 polygons 数组');
  }
  if (parsed.polygons.length > 64) throw new Error('AI 多边形过多，请缩小区域');
  let total = 0;
  return parsed.polygons.map((polygon: unknown): WalkabilityAiPolygon => {
    if (!record(polygon) || Object.keys(polygon).length !== 2 ||
      !['walkable', 'blocked', 'unknown'].includes(polygon.state as string) ||
      !Array.isArray(polygon.points) || polygon.points.length < 3 || polygon.points.length > 128) {
      throw new Error('AI 多边形格式错误');
    }
    total += polygon.points.length;
    if (total > 4096) throw new Error('AI 顶点过多，请缩小区域');
    const points = polygon.points.map((point: unknown): [number, number] => {
      if (!Array.isArray(point) || point.length !== 2 ||
        !point.every((n: unknown) => typeof n === 'number' && Number.isFinite(n)) ||
        point[0] < 0 || point[0] > width || point[1] < 0 || point[1] > height) {
        throw new Error('AI 顶点必须为区域图片内的有限像素坐标');
      }
      return [point[0] as number, point[1] as number];
    });
    const area = points.reduce((sum, point, i) => {
      const next = points[(i + 1) % points.length]!;
      return sum + point[0] * next[1] - next[0] * point[1];
    }, 0);
    if (Math.abs(area) < 1e-6) throw new Error('AI 多边形面积必须大于零');
    return { state: polygon.state as WalkabilityAiPolygon['state'], points };
  });
}
