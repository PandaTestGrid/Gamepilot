import { expect, it } from 'vitest';
import { moveRegion, resizeRegion, regionHit, handles } from './region-geometry';
it('moves inside image bounds without changing dimensions', () => {
  expect(moveRegion({ x: 0.2, y: 0.2, width: 0.3, height: 0.4 }, { x: 2, y: -2 })).toEqual({
    x: 0.7,
    y: 0,
    width: 0.3,
    height: 0.4,
  });
});
it('resizes all eight handles preserving positive bounds and opposite edges', () => {
  const box = { x: 0.2, y: 0.2, width: 0.3, height: 0.4 };
  for (const handle of handles) {
    const result = resizeRegion(box, handle, { x: 2, y: -2 }, { x: 0.01, y: 0.01 });
    expect(result.x).toBeGreaterThanOrEqual(0);
    expect(result.y).toBeGreaterThanOrEqual(0);
    expect(result.x + result.width).toBeLessThanOrEqual(1);
    expect(result.y + result.height).toBeLessThanOrEqual(1);
    expect(result.width).toBeGreaterThan(0);
    expect(result.height).toBeGreaterThan(0);
  }
});
it('prioritizes selected overlapping regions and recognizes corner handles', () => {
  const regions = {
    hand: { x: 0.1, y: 0.1, width: 0.3, height: 0.3 },
    bottom: { x: 0.1, y: 0.1, width: 0.3, height: 0.3 },
  };
  expect(regionHit(regions, 'hand', { x: 0.1, y: 0.1 }, { x: 0.01, y: 0.01 })).toEqual({
    id: 'hand',
    handle: 'nw',
  });
  expect(regionHit(regions, 'bottom', { x: 0.2, y: 0.2 }, { x: 0.01, y: 0.01 })).toEqual({
    id: 'bottom',
    handle: null,
  });
});
