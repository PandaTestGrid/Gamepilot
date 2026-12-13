import { describe, expect, it } from 'vitest';
import {
  centerRange,
  decimatePoints,
  dragRange,
  effectiveRange,
  formatAxisValues,
  formatTime,
  formatValue,
  mergeDomains,
  nearestPoint,
  seriesDomain,
  toZoom,
  yRange,
} from './chart-logic';

describe('chart-logic', () => {
  it('fits the y range to the data instead of forcing a huge span', () => {
    const [low, high] = yRange(58, 61);
    expect(low).toBeGreaterThan(50);
    expect(high).toBeLessThan(70);
    // 贴 0 的曲线留一点底边，不压在横轴上。
    const [flatLow, flatHigh] = yRange(0, 0);
    expect(flatLow).toBeLessThan(0);
    expect(flatLow).toBeGreaterThan(-0.1 * flatHigh);
    expect(flatHigh).toBe(1);
    const [rangeLow] = yRange(5, 100);
    expect(rangeLow).toBeLessThan(0);
    expect(rangeLow).toBeGreaterThan(-10);
    expect(yRange(null, null)[1]).toBe(1);
  });

  it('formats values and time compactly', () => {
    expect(formatValue(0.123)).toBe('0.12');
    expect(formatValue(59.96)).toBe('60');
    expect(formatValue(123.4)).toBe('123');
    expect(formatValue(458123)).toBe('458,123');
    expect(formatValue(null)).toBe('—');
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(75)).toBe('1:15');
    expect(formatTime(3725)).toBe('1:02:05');
  });

  it('keeps neighbouring axis ticks distinguishable', () => {
    expect(formatAxisValues([459000, 459500, 460000])).toEqual(['459.0k', '459.5k', '460.0k']);
    expect(formatAxisValues([0, 2.5, 5, 7.5])).toEqual(['0.0', '2.5', '5.0', '7.5']);
    expect(formatAxisValues([0, 10, 20, 30])).toEqual(['0', '10', '20', '30']);
    expect(formatAxisValues([0, 200000, 400000])).toEqual(['0k', '200k', '400k']);
    expect(formatAxisValues([null, null])).toEqual(['', '']);
  });

  it('finds the nearest point', () => {
    const points: [number, number][] = [[0, 1], [2, 5], [4, 9]];
    expect(nearestPoint(points, 2.9)).toEqual([2, 5]);
    expect(nearestPoint(points, 3.1)).toEqual([4, 9]);
    expect(nearestPoint(points, -5)).toEqual([0, 1]);
    expect(nearestPoint(points, 99)).toEqual([4, 9]);
    expect(nearestPoint([], 1)).toBeNull();
  });

  it('merges series domains', () => {
    const a = seriesDomain([{ points: [[1, 0], [9, 0]] }]);
    const b = seriesDomain([{ points: [[0, 0], [5, 0]] }]);
    expect(a).toEqual([1, 9]);
    expect(mergeDomains([a, b, null])).toEqual([0, 9]);
    expect(mergeDomains([null])).toBeNull();
  });

  it('drags the zoom window inside the domain with a minimum span', () => {
    const domain = [0, 100] as const;
    expect(dragRange('move', [10, 30], 500, domain)).toEqual([80, 100]);
    expect(dragRange('move', [10, 30], -500, domain)).toEqual([0, 20]);
    expect(dragRange('left', [10, 30], 100, domain)).toEqual([28, 30]);
    expect(dragRange('right', [10, 30], -100, domain)).toEqual([10, 12]);
    expect(dragRange('right', [10, 30], 500, domain)).toEqual([10, 100]);
    expect(centerRange([0, 20], 95, domain)).toEqual([80, 100]);
  });

  it('keeps following the newest data when the window touches the end', () => {
    const zoom = toZoom([70, 100], [0, 100]);
    expect(zoom).toEqual({ min: 70, max: 100, follow: true });
    expect(effectiveRange(zoom, [0, 160])).toEqual([130, 160]);
    const pinned = toZoom([10, 40], [0, 100]);
    expect(pinned?.follow).toBe(false);
    expect(effectiveRange(pinned, [0, 160])).toEqual([10, 40]);
  });

  it('treats a full-width or too-small window as no zoom', () => {
    expect(toZoom([0, 100], [0, 100])).toBeNull();
    expect(toZoom([10, 11], [0, 100])).toBeNull();
    expect(effectiveRange({ min: 200, max: 300, follow: false }, [0, 100])).toBeNull();
    expect(effectiveRange(null, [0, 100])).toBeNull();
  });
});

describe('decimatePoints', () => {
  it('keeps every point when the window is small', () => {
    const points: [number, number][] = Array.from({ length: 50 }, (_, i) => [i, i]);
    expect(decimatePoints(points, [0, 49], 200)).toHaveLength(50);
  });

  it('keeps the window edges, the global extremes and stays sorted', () => {
    const points: [number, number][] = Array.from({ length: 5000 }, (_, i) => [i, Math.sin(i / 10)]);
    points[123] = [123, 999];
    points[4321] = [4321, -999];
    const out = decimatePoints(points, [0, 4999], 600);
    expect(out.length).toBeLessThanOrEqual(600);
    expect(out[0]?.[0]).toBe(0);
    expect(out.at(-1)?.[0]).toBe(4999);
    expect(out.some(([, y]) => y === 999)).toBe(true);
    expect(out.some(([, y]) => y === -999)).toBe(true);
    expect(out.every((point, i) => i === 0 || point[0] >= out[i - 1]![0])).toBe(true);
  });

  it('only returns points inside the asked window', () => {
    const points: [number, number][] = Array.from({ length: 100 }, (_, i) => [i, i]);
    const out = decimatePoints(points, [20, 30], 1000);
    expect(out).toHaveLength(11);
    expect(out[0]?.[0]).toBe(20);
    expect(out.at(-1)?.[0]).toBe(30);
  });
});
