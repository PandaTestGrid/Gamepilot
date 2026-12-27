import { beforeEach, describe, expect, it } from 'vitest';

import { markupPath, paintScreenMarkup, type MarkupContext } from '@/lib/device/screen-markup';
import { useScreenMarkupStore } from '@/stores/screenMarkup.store';

function fakeContext(): MarkupContext & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 0,
    lineCap: 'round',
    lineJoin: 'round',
    beginPath: () => calls.push('begin'),
    moveTo: (x, y) => calls.push(`move:${x.toFixed(2)},${y.toFixed(2)}`),
    lineTo: (x, y) => calls.push(`line:${x.toFixed(2)},${y.toFixed(2)}`),
    arc: (x, y, radius) => calls.push(`arc:${x.toFixed(1)},${y.toFixed(1)},${radius}`),
    stroke: () => calls.push('stroke'),
    fill: () => calls.push('fill'),
  };
}

beforeEach(() => {
  useScreenMarkupStore.setState({ enabled: false, strokes: {} });
});

describe('screen markup', () => {
  it('builds an SVG path from normalized points', () => {
    expect(markupPath([[0.1, 0.2], [0.3, 0.4]])).toBe('M 0.1 0.2 L 0.3 0.4');
    expect(markupPath([])).toBe('');
  });

  it('paints strokes scaled to the frame and keeps single points visible', () => {
    const ctx = fakeContext();
    paintScreenMarkup(ctx, 1000, 500, [
      { id: 'dot', points: [[0.1, 0.2]] },
      { id: 'line', points: [[0.1, 0.2], [0.9, 0.8]] },
    ]);
    expect(ctx.calls).toContain('arc:100.0,100.0,3.5');
    expect(ctx.calls).toContain('arc:100.0,100.0,2');
    expect(ctx.calls).toContain('move:100.00,100.00');
    expect(ctx.calls).toContain('line:900.00,400.00');
  });

  it('stores strokes per device and clears without touching other devices', () => {
    useScreenMarkupStore.getState().addStroke('a', { id: 'one', points: [[0, 0], [1, 1]] });
    useScreenMarkupStore.getState().addStroke('b', { id: 'two', points: [[0, 0]] });
    expect(useScreenMarkupStore.getState().strokes.a).toHaveLength(1);
    useScreenMarkupStore.getState().clear('a');
    expect(useScreenMarkupStore.getState().strokes.a).toEqual([]);
    expect(useScreenMarkupStore.getState().strokes.b).toHaveLength(1);
    useScreenMarkupStore.getState().toggleEnabled();
    expect(useScreenMarkupStore.getState().enabled).toBe(true);
  });
});
