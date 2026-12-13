/** AI 水平：五档对应引擎搜索深度（越深越强也越慢）。 */
export const AI_LEVELS = [
  { name: '菜鸟', depth: 6 },
  { name: '业余', depth: 10 },
  { name: '高手', depth: 16 },
  { name: '大师', depth: 20 },
  { name: '传奇', depth: 24 },
] as const;

/** 当前深度最接近哪一档；正好在两档中间取低的一档。 */
export function levelIndex(depth: number): number {
  let best = 0;
  AI_LEVELS.forEach((level, index) => {
    if (Math.abs(level.depth - depth) < Math.abs(AI_LEVELS[best]!.depth - depth)) best = index;
  });
  return best;
}
