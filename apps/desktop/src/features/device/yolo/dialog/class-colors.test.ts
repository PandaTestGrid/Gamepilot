import { describe, expect, it } from 'vitest';
import { createClassColors } from './class-colors';

describe('category colors', () => {
  it('shares colors by normalized class rather than box order or role', () => {
    const color = createClassColors();
    expect(color('按钮')).toBe(color(' 按钮 '));
    expect(color('敌人')).not.toBe(color('按钮'));
    expect(color('按钮')).toBe(color('按钮'));
  });
  it('keeps existing colors and does not cycle after six classes', () => {
    const color = createClassColors();
    const original = color('按钮');
    const colors = ['按钮', ...Array.from({ length: 30 }, (_, i) => `类别${i}`)].map(color);
    expect(new Set(colors).size).toBe(colors.length);
    expect(color('按钮')).toBe(original);
  });
});
