import { expect, it } from 'vitest';

import { fitTrail, integrateTrail } from './demo-trail';

it('按方向逐帧累加，零向量原地记点', () => {
  const points = integrateTrail([
    { dx: 0, dy: -1 },
    { dx: 0, dy: -1 },
    { dx: 0, dy: 0 },
    { dx: 1, dy: 0 },
  ]);
  expect(points).toHaveLength(5);
  expect(points[0]).toEqual({ x: 0, y: 0 });
  expect(points[1]?.y).toBe(-1);
  expect(points[2]?.y).toBe(-2);
  expect(points[3]).toEqual({ x: 0, y: -2 });
  expect(points[4]).toEqual({ x: 1, y: -2 });
});

it('斜向输入按单位长度移动，不会比直行更快', () => {
  const [start, diagonal] = integrateTrail([{ dx: 1, dy: 1 }]);
  expect(Math.hypot((diagonal?.x ?? 0) - (start?.x ?? 0), (diagonal?.y ?? 0) - (start?.y ?? 0))).toBeCloseTo(
    1,
  );
});

it('转镜头后同样的「前进」会画向世界坐标的不同方向', () => {
  const straight = integrateTrail([{ dx: 0, dy: -1 }]);
  const turned = integrateTrail([
    { dx: 0, dy: 0, yaw: Math.PI / 2 },
    { dx: 0, dy: -1, yaw: Math.PI / 2 },
  ]);
  expect(straight[1]?.y).toBeCloseTo(-1);
  expect(straight[1]?.x).toBeCloseTo(0);
  // 镜头转 90° 后，「前」变成水平方向（方向符号是约定，不是真实转速）
  expect(Math.abs(turned[2]?.x ?? 0)).toBeCloseTo(1);
  expect(turned[2]?.y).toBeCloseTo(0);
});

it('等比缩放进画布并留边', () => {
  const fitted = fitTrail(
    [
      { x: 0, y: 0 },
      { x: 100, y: 50 },
    ],
    120,
    80,
    6,
  );
  const xs = fitted.points.map((point) => point.x);
  const ys = fitted.points.map((point) => point.y);
  expect(Math.min(...xs)).toBeGreaterThanOrEqual(6);
  expect(Math.max(...xs)).toBeLessThanOrEqual(114);
  expect(Math.min(...ys)).toBeGreaterThanOrEqual(6);
  expect(Math.max(...ys)).toBeLessThanOrEqual(74);
  expect(fitted.viewBox).toBe('0 0 120 80');
});

it('单点轨迹也不会除零', () => {
  const fitted = fitTrail([{ x: 5, y: 5 }], 100, 100);
  expect(fitted.points).toHaveLength(1);
  expect(Number.isFinite(fitted.points[0]?.x)).toBe(true);
});
