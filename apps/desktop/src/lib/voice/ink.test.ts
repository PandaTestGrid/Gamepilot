import { describe, expect, it } from 'vitest';

import {
  DEFAULT_INK_COLOR,
  DEFAULT_INK_TOOL,
  INK_PALETTE,
  inkColorValue,
  isInkColor,
  isInkTool,
  paintInk,
  type InkContext,
  type InkStroke,
} from './ink';

function fakeContext(): InkContext & { readonly calls: string[]; readonly widths: number[]; readonly alphas: number[] } {
  const calls: string[] = [];
  const widths: number[] = [];
  const alphas: number[] = [];
  return {
    calls,
    widths,
    alphas,
    strokeStyle: '',
    fillStyle: '',
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'round',
    lineJoin: 'round',
    beginPath() { calls.push('begin'); },
    moveTo(x, y) { calls.push(`move:${x},${y}`); },
    lineTo(x, y) { calls.push(`line:${x},${y}`); },
    arc(x, y, radius) { calls.push(`arc:${x},${y},${radius}`); },
    fill() { calls.push('fill'); },
    stroke() { calls.push('stroke'); widths.push(this.lineWidth); alphas.push(this.globalAlpha); },
  };
}

describe('屏幕画笔', () => {
  it('调色板包含参考色组，默认值与校验器一致', () => {
    expect(INK_PALETTE.map((color) => color.id)).toEqual(['red', 'yellow', 'blue', 'green', 'purple', 'white', 'black']);
    expect(inkColorValue(DEFAULT_INK_COLOR)).toBe('#ff453a');
    expect(inkColorValue('blue')).toBe('#0a84ff');
    expect(inkColorValue('missing')).toBe('#ff453a');
    expect(isInkColor('green')).toBe(true);
    expect(isInkColor('pink')).toBe(false);
    expect(isInkTool(DEFAULT_INK_TOOL)).toBe(true);
    expect(isInkTool('crayon')).toBe(false);
  });

  it('细笔比马克笔更细且不透明，坐标按画面尺寸归一化', () => {
    const pen: InkStroke = { id: 'p', points: [[0, 0], [0.5, 0.5]], tool: 'pen', color: '#ff453a' };
    const marker: InkStroke = { id: 'm', points: [[0.1, 0.2], [0.3, 0.4]], tool: 'marker', color: '#0a84ff' };
    const ctx = fakeContext();
    paintInk(ctx, 1000, 500, [pen, marker]);
    expect(ctx.widths).toHaveLength(2);
    expect(ctx.widths[0]).toBeLessThan(ctx.widths[1]!);
    expect(ctx.alphas[0]).toBe(1);
    expect(ctx.alphas[1]).toBeCloseTo(0.42);
    expect(ctx.calls).toContain('move:0,0');
    expect(ctx.calls).toContain('line:500,250');
    expect(ctx.calls).toContain('move:100,100');
    expect(ctx.calls).toContain('line:300,200');
    expect(ctx.globalAlpha).toBe(1);
  });

  it('单点笔迹绘制成圆点；空列表和无效尺寸不绘制', () => {
    const dot: InkStroke = { id: 'd', points: [[0.5, 0.5]], tool: 'pen', color: '#30d158' };
    const ctx = fakeContext();
    paintInk(ctx, 800, 600, [dot]);
    expect(ctx.calls.some((call) => call.startsWith('arc:400,300,'))).toBe(true);
    expect(ctx.calls).toContain('fill');
    expect(ctx.calls).not.toContain('stroke');

    const empty = fakeContext();
    paintInk(empty, 800, 600, []);
    expect(empty.calls).toHaveLength(0);
    const zero = fakeContext();
    paintInk(zero, 0, 0, [dot]);
    expect(zero.calls).toHaveLength(0);
  });
});
