/** AI 水平：五档对应 KataGo 的搜索访问数和单步思考时间上限（越多越强也越慢）。 */
export const AI_LEVELS = [
  { name: '菜鸟', visits: 8, timeMs: 2000 },
  { name: '业余', visits: 40, timeMs: 3000 },
  { name: '高手', visits: 120, timeMs: 5000 },
  { name: '大师', visits: 400, timeMs: 10000 },
  { name: '传奇', visits: 1200, timeMs: 20000 },
] as const;

export const DEFAULT_LEVEL = 2;

/** 存档里的档位：不合法就用默认档。 */
export function parseLevel(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < AI_LEVELS.length
    ? value
    : DEFAULT_LEVEL;
}

export const KOMIS = [0, 5.5, 6.5, 7, 7.5] as const;
export const DEFAULT_KOMI = 7.5;

export const RULES = [
  { id: 'chinese', name: '中国规则' },
  { id: 'japanese', name: '日本规则' },
] as const;
export type Rules = (typeof RULES)[number]['id'];
export const DEFAULT_RULES: Rules = 'chinese';

export function parseKomi(value: unknown): number {
  return typeof value === 'number' && (KOMIS as readonly number[]).includes(value) ? value : DEFAULT_KOMI;
}

export function parseRules(value: unknown): Rules {
  return RULES.find((rule) => rule.id === value)?.id ?? DEFAULT_RULES;
}
