/** 中栏只读采集预览；不创建路点，不改变地图处理参数。 */
import { type ReactNode, useEffect, useRef, useState } from 'react';

import type { NavScanStatus } from '@/lib/rpc/nav';
import { scanStatusLabel } from './scan-status';
import { scanPreviewGeometry } from './scan-preview-geometry';
import { usePreviewDisplay } from './use-preview-display';
import { useMatchFrameFollow } from './use-match-frame-follow';

interface CapturePreviewProps {
  readonly image: string | null;
  readonly width: number;
  readonly height: number;
  readonly onClose: () => void;
  readonly status?: NavScanStatus | null;
  readonly scanning?: boolean;
  readonly error?: string;
  readonly onDisplayed?: (scanId: string, placed: number) => void;
}

export function CapturePreview({ image, width, height, status, scanning = false, error, onDisplayed }: CapturePreviewProps): ReactNode {
  const display = usePreviewDisplay(image, scanning ? status?.scanId : undefined, status?.placed, onDisplayed);
  const matchLost = status?.lastOutcome === 'unaligned' || status?.lastOutcome === 'waiting-content';
  const zoom = 1;
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      // Scrollbars change the content box, not the viewport's outer size.
      // Using contentRect here feeds scrollbar appearance back into zoom.
      setSize({ width: element.offsetWidth, height: element.offsetHeight });
    });
    observer.observe(element, { box: 'border-box' });
    return () => observer.disconnect();
  }, []);
  const ratio = (width || natural.width) / (height || natural.height) || 1;
  const fitWidth = Math.min(size.width, size.height * ratio);
  const imageWidth = Math.max(1, fitWidth * zoom);
  const imageHeight = imageWidth / ratio;
  const geometry = scanPreviewGeometry({ width, height, ...status }, size, zoom);
  useMatchFrameFollow(viewport, scanning && !!image && !!status?.frameRect,
    geometry.frameLeft, geometry.frameTop, geometry.frameWidth, geometry.frameHeight);
  return <section aria-label="采集大图预览" className="flex min-h-0 flex-1 flex-col bg-canvas">
    {scanning ? <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-2 py-1 text-badge tabular-nums text-dim">
      <span role="status">{scanStatusLabel(status)}</span>
      {status ? <span>{status.placed} 已拼接 / {status.frames} 帧</span> : null}
      {status?.sourceFrameIndex != null ? <span>源帧 {status.sourceFrameIndex}</span> : null}
      {status?.processingMs != null ? <span>处理 {status.processingMs.toFixed(0)} ms</span> : null}
      {status?.bufferFrames ? <span>待拼 {status.bufferFrames} 帧</span> : null}
      {status?.frameAgeMs != null ? <span>帧龄 {(status.frameAgeMs / 1000).toFixed(1)} s</span> : null}
    </div> : null}
    {error ? <p role="alert" className="shrink-0 break-words border-b border-line px-2 py-1 text-badge text-failed">{error}</p> : null}
    <div ref={viewport} className="min-h-0 flex-1 overflow-auto" style={{ scrollbarGutter: 'stable', overflowAnchor: 'none' }} tabIndex={0} aria-label="采集预览画面">
      {scanning ? <div data-testid="scan-world-canvas" className="relative min-h-full min-w-full" style={{ width: geometry.width, height: geometry.height, backgroundColor: 'var(--color-canvas)', backgroundImage: 'radial-gradient(circle, var(--color-line) 1px, transparent 1px)', backgroundSize: '24px 24px' }}>
        {image ? <img {...display} src={image} alt="采集大图" draggable={false} style={{ position: 'absolute', left: geometry.imageLeft, top: geometry.imageTop, width: width * geometry.scale, height: height * geometry.scale, maxWidth: 'none' }} /> : null}
        {image && status?.frameRect ? <div aria-label="当前拼接区域" className={`pointer-events-none absolute border-2 border-white ${matchLost ? 'border-dashed opacity-50' : ''}`} style={{ left: geometry.frameLeft, top: geometry.frameTop, width: geometry.frameWidth, height: geometry.frameHeight, zIndex: 1, boxShadow: '0 0 0 1px rgba(0, 0, 0, .9)' }} /> : null}
      </div> : image ? <div className="flex min-h-full min-w-full items-center justify-center" style={{ width: imageWidth, height: imageHeight }}>
        <img src={image} alt="采集大图" width={imageWidth} height={imageHeight} style={{ width: imageWidth, height: imageHeight, maxWidth: 'none' }}
          onLoad={(event) => setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
      </div> : null}
    </div>
  </section>;
}
