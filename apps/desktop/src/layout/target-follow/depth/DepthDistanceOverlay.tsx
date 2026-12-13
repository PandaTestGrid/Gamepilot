/** Passive distance grid from the displayed depth frame; never requests inference. */
import { useEffect, useId, useRef, useState } from 'react';
import { decodeDepth, type DepthEstimate } from '@/lib/rpc/depth';

const COLUMNS = 6;
export function DepthDistanceOverlay({ depth }: { depth: DepthEstimate }) {
  const id = useId().replace(/:/g, '');
  const svg = useRef<SVGSVGElement>(null);
  const [displayWidth, setDisplayWidth] = useState(360);
  useEffect(() => {
    const element = svg.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => { const box = entries[0]?.contentRect; if (box?.width && box.height) setDisplayWidth(Math.min(box.width, box.height * depth.width / depth.height)); });
    observer.observe(element);
    return () => observer.disconnect();
  }, [depth.width, depth.height]);
  const sourceStep = depth.width / COLUMNS;
  const rows = Math.ceil(depth.height / sourceStep);
  const [sampled, setSampled] = useState<{ source: DepthEstimate; values: (number | null)[] } | null>(null);
  useEffect(() => {
    let cancelled = false;
    const sampleY = (row: number) => Math.min(depth.height - 1, Math.floor((row * sourceStep + Math.min(depth.height, (row + 1) * sourceStep)) / 2));
    const publish = (values: (number | null)[]) => { if (!cancelled) setSampled({ source: depth, values }); };
    const distance = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1 ? Math.round((1 - value) * 100) : null;
    if (depth.image) {
      const image = new Image();
      image.onload = () => {
        if (cancelled) return;
        try {
          const canvas = document.createElement('canvas');
          canvas.width = COLUMNS; canvas.height = rows;
          const context = canvas.getContext('2d', { willReadFrequently: true });
          if (!context) return;
          context.imageSmoothingEnabled = false;
          for (let row = 0; row < rows; row += 1) {
            context.drawImage(image, 0, sampleY(row), depth.width, 1, 0, row, COLUMNS, 1);
          }
          const pixels = context.getImageData(0, 0, COLUMNS, rows).data;
          publish(Array.from({ length: COLUMNS * rows }, (_, index) => pixels[index * 4 + 3] ? distance((pixels[index * 4] ?? 0) / 255) : null));
        } catch { publish([]); }
      };
      image.onerror = () => publish([]);
      image.src = depth.image;
      return () => { cancelled = true; image.onload = null; image.onerror = null; };
    }
    try {
      const values = decodeDepth(depth.depth, depth.width, depth.height);
      publish(Array.from({ length: COLUMNS * rows }, (_, index) => {
        const x = Math.min(depth.width - 1, Math.floor((index % COLUMNS + .5) * depth.width / COLUMNS));
        const y = sampleY(Math.floor(index / COLUMNS));
        return distance(values[y * depth.width + x] ?? NaN);
      }));
    } catch { publish([]); }
    return () => { cancelled = true; };
  }, [depth, rows, sourceStep]);
  const values = sampled?.source === depth ? sampled.values : [];
  const gridHeight = displayWidth * depth.height / depth.width;
  const cellWidth = displayWidth / COLUMNS;
  const cellHeight = cellWidth;
  return <svg ref={svg} viewBox={`0 0 ${displayWidth} ${gridHeight}`} preserveAspectRatio="xMidYMid meet" className="pointer-events-none absolute inset-0 size-full" role="img" aria-label="相对距离网格，0近100远">
    <title>相对距离网格，0近100远</title>
    <defs><pattern id={`${id}-depth-grid`} width={cellWidth} height={cellHeight} patternUnits="userSpaceOnUse"><path d={`M ${cellWidth} 0 H 0 V ${cellHeight}`} fill="none" stroke="white" strokeOpacity="0.5" strokeWidth="1" /></pattern></defs>
    <rect width={displayWidth} height={gridHeight} fill={`url(#${id}-depth-grid)`} />
    <g fontSize="10" fill="#e5e7eb" className="tabular-nums" data-testid="depth-grid-values">
      {values.map((value, index) => <g key={index} transform={`translate(${(index % COLUMNS + .5) * cellWidth},${(Math.floor(index / COLUMNS) * cellHeight + Math.min(gridHeight, (Math.floor(index / COLUMNS) + 1) * cellHeight)) / 2})`}><text textAnchor="middle" dominantBaseline="central">{value ?? '—'}</text></g>)}
    </g>
  </svg>;
}
