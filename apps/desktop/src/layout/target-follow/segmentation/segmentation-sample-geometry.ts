import type { SegmentationRect } from '@/lib/rpc/segmentation';
import type { RegionPoint } from '../depth/depth-region-geometry';

export function segmentationSampleRect(start: RegionPoint, end: RegionPoint, width: number, height: number): SegmentationRect | null {
  const w = Math.abs(end.x - start.x), h = Math.abs(end.y - start.y);
  if (w < .01 || h < .01 || w * width < 4 || h * height < 4) return null;
  return [Math.min(start.x, end.x), Math.min(start.y, end.y), w, h];
}
