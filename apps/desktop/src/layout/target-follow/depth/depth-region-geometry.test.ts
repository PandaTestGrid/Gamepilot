import { expect, it } from 'vitest';
import { defaultAvoidance } from '@/lib/rpc/avoidance-types';
import { editDepthRegion, regionPointer } from './depth-region-geometry';

it('maps both letterbox orientations using viewport dimensions, rejecting bars', () => {
  const bounds = { left: 10, top: 20, width: 400, height: 400 };
  expect(regionPointer(210, 220, bounds, 1600, 800)).toEqual({ x: .5, y: .5 });
  expect(regionPointer(210, 30, bounds, 1600, 800)).toBeNull();
  expect(regionPointer(210, 30, bounds, 1600, 800, true)).toEqual({ x: .5, y: 0 });
  expect(regionPointer(30, 220, bounds, 800, 1600)).toBeNull();
  expect(regionPointer(110, 20, bounds, 800, 1600)).toEqual({ x: 0, y: 0 });
  expect(regionPointer(0, 0, bounds, 0, 10)).toBeNull();
});
it('constrains ROI edges to normalized bounds and minimum separation', () => {
  const start = { x: 0, y: 0 };
  expect(editDepthRegion(defaultAvoidance, 'top', start, { x: 0, y: 1 }).roiTop).toBeCloseTo(.79);
  expect(editDepthRegion(defaultAvoidance, 'bottom', start, { x: 0, y: 0 }).roiBottom).toBeCloseTo(.36);
  expect(editDepthRegion(defaultAvoidance, 'top', start, { x: 0, y: -1 }).roiTop).toBe(0);
});
it('draws reversed rectangles, enables masking, and enforces the minimum span at the image edge', () => {
  const c = editDepthRegion({ ...defaultAvoidance, maskEnabled: false }, 'draw', { x: .8, y: .9 }, { x: .2, y: .1 });
  expect(c).toMatchObject({ maskEnabled: true, maskLeft: .2, maskRight: .8, maskTop: .1, maskBottom: .9 });
  expect(editDepthRegion(c, 'draw', { x: 1, y: 1 }, { x: 1, y: 1 })).toMatchObject({ maskLeft: .99, maskRight: 1, maskTop: .99, maskBottom: 1 });
});
it('moves without changing size and clamps every resize corner', () => {
  const c = { ...defaultAvoidance, maskLeft: .2, maskRight: .6, maskTop: .3, maskBottom: .7 };
  const moved = editDepthRegion(c, 'move', { x: .4, y: .5 }, { x: 1, y: 0 });
  expect(moved.maskRight).toBe(1);
  expect(moved.maskTop).toBe(0);
  expect(moved.maskRight - moved.maskLeft).toBeCloseTo(.4);
  for (const corner of ['tl', 'tr', 'bl', 'br'] as const) {
    const resized = editDepthRegion(c, corner, { x: 0, y: 0 }, { x: .4, y: .5 });
    expect(resized.maskRight - resized.maskLeft).toBeGreaterThanOrEqual(.01);
    expect(resized.maskBottom - resized.maskTop).toBeGreaterThanOrEqual(.01);
  }
  expect(editDepthRegion(c, 'tl', { x: 0, y: 0 }, { x: 1, y: 1 }).maskLeft).toBeCloseTo(.59);
  expect(editDepthRegion(c, 'br', { x: 0, y: 0 }, { x: 0, y: 0 }).maskRight).toBeCloseTo(.21);
});
