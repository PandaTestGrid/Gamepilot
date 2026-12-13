/** AI 水平：五档对应搜索深度和单步思考时间（越深越强也越慢）。 */
export const AI_LEVELS = [
  { name: '菜鸟', depth: 4, timeMs: 500 },
  { name: '业余', depth: 8, timeMs: 1000 },
  { name: '高手', depth: 12, timeMs: 2000 },
  { name: '大师', depth: 18, timeMs: 4000 },
  { name: '传奇', depth: 30, timeMs: 8000 },
] as const;

export const DEFAULT_LEVEL = 2;

/** 存档里的档位：不合法就用默认档。 */
export function parseLevel(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < AI_LEVELS.length
    ? value
    : DEFAULT_LEVEL;
}
