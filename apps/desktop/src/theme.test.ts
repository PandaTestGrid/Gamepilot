import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');
const overlay = readFileSync(resolve(process.cwd(), 'src/features/device/screen/overlays.tsx'), 'utf8');
const token = (name: string): string => {
  const value = css.match(new RegExp(`--${name}:\\s*(#[a-f0-9]{6});`, 'i'))?.[1];
  if (!value) throw new Error(`Missing theme token: ${name}`);
  return value;
};
function luminance(hex: string): number {
  const rgb = [1, 3, 5].map((start) => {
    const channel = parseInt(hex.slice(start, start + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return rgb[0]! * 0.2126 + rgb[1]! * 0.7152 + rgb[2]! * 0.0722;
}
function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
}

describe('亮青色主题', () => {
  it('全局强调、主按钮、焦点与自定义光标保持一致', () => {
    expect(token('brand')).toBe('#17defe');
    expect(css).toContain('--primary: var(--brand)');
    expect(css).toContain('--ring: var(--brand)');
    expect(css).toContain("fill='%2317defe'");
    expect(css).not.toMatch(/4da3ff/i);
    expect(overlay).not.toContain('77,163,255');
    expect(overlay).toContain('var(--brand) 28%');
  });

  it('青色文字与焦点在所有深色层级可辨，主按钮深色文字满足 AA', () => {
    for (const background of ['bg-canvas', 'bg-panel', 'bg-raised', 'bg-active']) {
      expect(contrast(token('brand'), token(background))).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(token('brand'), token('primary-foreground'))).toBeGreaterThanOrEqual(4.5);
  });

  it('不改变成功、警告、失败与恢复的语义色', () => {
    expect(token('state-confirmed')).toBe('#4ade80');
    expect(token('state-pending')).toBe('#fbbf24');
    expect(token('state-failed')).toBe('#f87171');
    expect(token('state-recovery')).toBe('#fb7185');
  });
});
