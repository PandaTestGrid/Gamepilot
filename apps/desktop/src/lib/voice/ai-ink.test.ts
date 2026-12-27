import { describe, expect, it } from 'vitest';

import {
  AI_INK_TOP_INSET,
  aiInkColor,
  aiInkTtlMs,
  buildAiInkMarks,
  paintAiInk,
  type AiInkLabelMark,
  type AiInkStrokeMark,
} from './ai-ink';

const rect = { x: 100, y: 60, width: 800, height: 600 };
const options = { top: AI_INK_TOP_INSET, now: 1_000_000, prefix: 'test' };

function fakeContext(): { readonly ctx: CanvasRenderingContext2D; readonly calls: string[]; readonly fills: string[] } {
  const calls: string[] = [];
  const fills: string[] = [];
  const ctx = {
    strokeStyle: '', fillStyle: '', globalAlpha: 1, lineWidth: 1, lineCap: 'round', lineJoin: 'round',
    font: '', textBaseline: 'top',
    beginPath: () => calls.push('begin'),
    moveTo: (x: number, y: number) => calls.push(`move:${x},${y}`),
    lineTo: (x: number, y: number) => calls.push(`line:${x},${y}`),
    arc: (x: number, y: number, r: number) => calls.push(`arc:${x},${y},${r}`),
    stroke: () => calls.push('stroke'),
    fill: () => calls.push('fill'),
    fillRect: (x: number, y: number, w: number, h: number) => calls.push(`fillRect:${x},${y},${w},${h}`),
    strokeRect: (x: number, y: number, w: number, h: number) => calls.push(`strokeRect:${x},${y},${w},${h}`),
    measureText: (text: string) => ({ width: text.length * 10 }),
    fillText: (text: string, x: number, y: number) => { fills.push(`${text}@${x},${y}`); calls.push('fillText'); },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, calls, fills };
}

describe('AI 屏幕标注', () => {
  it('把目标窗口归一化坐标映射到覆盖层本地像素（含顶部 32px 偏移）', () => {
    const [pen] = buildAiInkMarks({ shape: 'pen', points: [[0.25, 0.5], [0.75, 0.5]], color: 'red', width: 6, ttlMs: 8000 }, rect, options) as AiInkStrokeMark[];
    expect(pen).toMatchObject({
      kind: 'stroke', color: '#ff453a', width: 6, alpha: 1, expiresAt: 1_008_000,
      points: [[300, 328], [700, 328]],
    });

    const [marker] = buildAiInkMarks({ shape: 'marker', points: [[0, 0], [1, 1]] }, rect, options) as AiInkStrokeMark[];
    expect(marker).toMatchObject({ color: '#ffb547', alpha: 0.42, width: 18 });
    expect(marker!.points[0]).toEqual([100, 28]);
    expect(marker!.points[1]).toEqual([900, 628]);
  });

  it('把 circle/ellipse 转成闭环折线，label 生成带位置和样式的文字标注', () => {
    const [circle] = buildAiInkMarks({ shape: 'circle', cx: 0.5, cy: 0.5, r: 0.1, color: 'blue' }, rect, options) as AiInkStrokeMark[];
    expect(circle!.points).toHaveLength(37);
    expect(circle!.points[0]).toEqual([580, 328]);
    expect(circle!.points[18]).toEqual([420, 328]);
    expect(circle!.color).toBe('#0a84ff');

    const [ellipse] = buildAiInkMarks({ shape: 'ellipse', cx: 0.5, cy: 0.5, rx: 0.2, ry: 0.1, angle: 90 }, rect, options) as AiInkStrokeMark[];
    expect(ellipse!.points).toHaveLength(37);
    const xs = ellipse!.points.map(([x]) => x);
    expect(Math.min(...xs)).toBeCloseTo(440, 0);
    expect(Math.max(...xs)).toBeCloseTo(560, 0);

    const [label] = buildAiInkMarks({ shape: 'label', x: 0.5, y: 0.25, text: '手机在这里', color: 'amber', bg: false }, rect, options) as AiInkLabelMark[];
    expect(label).toMatchObject({ kind: 'label', x: 500, y: 178, text: '手机在这里', color: '#ffb547', bg: false, fontSize: 15, expiresAt: 1_010_000 });
  });

  it('TTL 默认 10 秒、限制在 2–20 秒；空标注/clear 不生成墨迹；颜色回退', () => {
    expect(aiInkTtlMs(undefined)).toBe(10_000);
    expect(aiInkTtlMs(500)).toBe(2_000);
    expect(aiInkTtlMs(99_000)).toBe(20_000);
    expect(aiInkTtlMs(Number.NaN)).toBe(10_000);
    expect(aiInkColor('rose', '#000000')).toBe('#ff5c8a');
    expect(aiInkColor('#12abef', '#000000')).toBe('#12abef');
    expect(aiInkColor('unknown', '#123456')).toBe('#123456');
    expect(buildAiInkMarks({ shape: 'clear' }, rect, options)).toEqual([]);
    expect(buildAiInkMarks({ shape: 'label', x: 0.5, y: 0.5, text: '   ' }, rect, options)).toEqual([]);
    expect(buildAiInkMarks({ shape: 'pen', points: [] }, rect, options)).toEqual([]);
    expect(buildAiInkMarks({ shape: 'pen', points: [[0.5, 0.5], [0.6, 0.6]] }, { x: 0, y: 0, width: 0, height: 100 }, options)).toEqual([]);
  });

  it('绘制笔迹与文字标签，并跳过已过期标注', () => {
    const marks = [
      ...buildAiInkMarks({ shape: 'pen', points: [[0.25, 0.5], [0.75, 0.5]], color: 'red' }, rect, options),
      ...buildAiInkMarks({ shape: 'label', x: 0.5, y: 0.25, text: '手机在这里' }, rect, options),
    ];
    const { ctx, calls, fills } = fakeContext();
    paintAiInk(ctx, 1200, 800, marks, 1_003_000);
    expect(calls).toContain('move:300,328');
    expect(calls).toContain('line:700,328');
    expect(calls).toContain('stroke');
    expect(calls.some((call) => call.startsWith('fillRect:'))).toBe(true);
    expect(calls.some((call) => call.startsWith('strokeRect:'))).toBe(true);
    expect(fills).toEqual(['手机在这里@508,184']);

    const expired = fakeContext();
    paintAiInk(expired.ctx, 1200, 800, marks, 1_020_000);
    expect(expired.calls).toHaveLength(0);
  });
});
