import { describe, expect, it } from 'vitest';
import { scanPreviewGeometry } from './scan-preview-geometry';

describe('live scan world geometry', () => {
  const viewport = { width: 800, height: 600 };
  const frameRect = { x: 0, y: 0, width: 200, height: 200 };
  it('leaves unexplored background around the first frame', () => {
    const geometry = scanPreviewGeometry({ width: 200, height: 200, frameRect }, viewport, 1);
    expect(geometry.imageLeft).toBeGreaterThan(0);
    expect(geometry.imageTop).toBeGreaterThan(0);
    expect(geometry.scale * 200).toBe(300);
  });
  it('keeps scale and existing pixels stationary as bounds expand left and up', () => {
    const initial = scanPreviewGeometry({ width: 200, height: 200, frameRect }, viewport, 1);
    const grown = scanPreviewGeometry({ width: 240, height: 220, originX: -40, originY: -20, frameRect: { ...frameRect, x: -40, y: -20 } }, viewport, 1);
    expect(grown.scale).toBe(initial.scale);
    expect(grown.imageLeft + 40 * grown.scale).toBe(initial.imageLeft);
    expect(grown.imageTop + 20 * grown.scale).toBe(initial.imageTop);
  });
  it('uses scrollable extent instead of shrinking a large stitched map', () => {
    const geometry = scanPreviewGeometry({ width: 1200, height: 1000, frameRect }, viewport, 1);
    expect(geometry.width).toBeGreaterThan(viewport.width);
    expect(geometry.height).toBeGreaterThan(viewport.height);
    expect(geometry.scale).toBe(1.5);
  });
});
