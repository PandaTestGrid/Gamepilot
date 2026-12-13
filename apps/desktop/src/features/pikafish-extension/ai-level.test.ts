import { describe, expect, it } from 'vitest';
import { AI_LEVELS, levelIndex } from './ai-level';

describe('AI 水平', () => {
  it('五档从菜鸟到传奇，深度逐档加深', () => {
    expect(AI_LEVELS.map((level) => level.name)).toEqual(['菜鸟', '业余', '高手', '大师', '传奇']);
    const depths = AI_LEVELS.map((level) => level.depth);
    expect([...depths].sort((a, b) => a - b)).toEqual(depths);
  });

  it('当前深度对应最接近的一档；正好在两档中间取低的一档', () => {
    expect(levelIndex(6)).toBe(0);
    expect(levelIndex(16)).toBe(2);
    expect(levelIndex(12)).toBe(1);
    expect(levelIndex(13)).toBe(1);
    expect(levelIndex(14)).toBe(2);
    expect(levelIndex(30)).toBe(4);
    expect(levelIndex(8)).toBe(0);
  });
});
