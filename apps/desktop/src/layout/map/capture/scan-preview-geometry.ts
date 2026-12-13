/** Stable world-space preview: growing stitched bounds never rescale earlier pixels. */
export interface ScanPreviewBounds {
  readonly width: number;
  readonly height: number;
  readonly originX?: number;
  readonly originY?: number;
  readonly frameRect?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null;
}

export function scanPreviewGeometry(bounds: ScanPreviewBounds, viewport: { width: number; height: number }, zoom: number) {
  const frame = bounds.frameRect ?? { x: 0, y: 0, width: bounds.width, height: bounds.height };
  const anchorWidth = Math.max(1, frame.width);
  const anchorHeight = Math.max(1, frame.height);
  const scale = Math.max(0.01, Math.min(viewport.width / (anchorWidth * 2), viewport.height / (anchorHeight * 2))) * zoom;
  const originX = bounds.originX ?? 0;
  const originY = bounds.originY ?? 0;
  // Anchor the first frame, not the changing accumulated bounds. Only add scroll
  // extent when growth crosses an edge; never recenter for each new placement.
  const offsetX = Math.max((viewport.width - anchorWidth * scale) / 2, 24 - originX * scale);
  const offsetY = Math.max((viewport.height - anchorHeight * scale) / 2, 24 - originY * scale);
  const width = Math.max(viewport.width, offsetX + (originX + bounds.width) * scale + 24);
  const height = Math.max(viewport.height, offsetY + (originY + bounds.height) * scale + 24);
  return { width, height, scale, imageLeft: offsetX + (bounds.originX ?? 0) * scale, imageTop: offsetY + (bounds.originY ?? 0) * scale,
    frameLeft: offsetX + frame.x * scale, frameTop: offsetY + frame.y * scale, frameWidth: frame.width * scale, frameHeight: frame.height * scale };
}
