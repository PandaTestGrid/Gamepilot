import { expect, it } from 'vitest';
import { arrowReferenceDirection, polygonCentroid } from './arrow-reference-geometry';
import { rectangle } from './annotation-geometry';

it('computes area centroid independent of vertex density and winding', () => {
  const polygon = [[0.1, 0.1], [0.3, 0.1], [0.8, 0.1], [0.8, 0.7], [0.1, 0.7]] as const;
  for (const points of [polygon, [...polygon].reverse()]) {
    const center = polygonCentroid(points)!;
    expect(center[0]).toBeCloseTo(0.45); expect(center[1]).toBeCloseTo(0.4);
  }
});
it('translates and clips tail-to-apex vector preserving native anisotropic heading and reversal', () => {
  const polygon = rectangle([0.2, 0.2], [0.8, 0.8]);
  const forward = arrowReferenceDirection(polygon, [0.3, 0.3], [1, 0.7], 1000, 200);
  expect(forward.center[0]).toBeCloseTo(0.5); expect(forward.center[1]).toBeCloseTo(0.5);
  expect(forward.tip[0]).toBeCloseTo(1);
  const angle = Math.atan2((forward.tip[1] - forward.center[1]) * 199, (forward.tip[0] - forward.center[0]) * 999);
  expect(angle).toBeCloseTo(Math.atan2(0.4 * 199, 0.7 * 999));
  const reverse = arrowReferenceDirection(polygon, [0.7, 0.6], [0.3, 0.3], 1000, 200);
  expect(reverse.tip[0]).toBeLessThan(reverse.center[0]); expect(reverse.tip[1]).toBeLessThan(reverse.center[1]);
});
it('rejects missing, zero-length, outside-tail and concave outside-centroid geometry', () => {
  const polygon = rectangle([0.2, 0.2], [0.8, 0.8]);
  expect(() => arrowReferenceDirection(polygon, null, null, 100, 100)).toThrow('尾部');
  expect(() => arrowReferenceDirection(polygon, [0.3, 0.3], [0.3, 0.3], 100, 100)).toThrow('过短');
  expect(() => arrowReferenceDirection(polygon, [0.1, 0.1], [0.3, 0.3], 100, 100)).toThrow('尾部必须');
  const u = [[0, 0], [1, 0], [1, 1], [0.8, 1], [0.8, 0.2], [0.2, 0.2], [0.2, 1], [0, 1]] as const;
  expect(() => arrowReferenceDirection(u, [0.1, 0.1], [0.1, 0.9], 100, 100)).toThrow('自动中心不在目标内');
});
