import { Grid2X2, Magnet } from 'lucide-react';
import { MapEditorIconButton } from '../walkability/MapEditorIconButton';
import { useId } from 'react';
import { useMapGridStore } from './map-grid.store';

export function MapGridControls({ editable = false }: { editable?: boolean }) {
  const { enabled, cellSize, setEnabled, setCellSize, snap, setSnap } = useMapGridStore();
  return <div role="group" aria-label="地图网格" className="flex items-center gap-2 text-badge">
    <MapEditorIconButton icon={Grid2X2} label="网格" active={enabled} onClick={() => setEnabled(!enabled)} />
    {enabled ? <label className="flex items-center gap-1">格宽<input aria-label="网格大小（原图像素）" type="number" min={1} max={32768} value={cellSize} onChange={event => setCellSize(Number(event.target.value))} className="h-6 w-16 rounded-sm border border-line bg-canvas px-1 text-fg" /><span className="text-dim">px</span></label> : null}
    {enabled && editable ? <MapEditorIconButton icon={Magnet} label="矩形对齐网格" active={snap} onClick={() => setSnap(!snap)} /> : null}
  </div>;
}

/** Screen-coordinate overlay, origin anchored to native map (0,0), never hit-tests. */
export function MapGridOverlay({ left, top, scale, viewportWidth, viewportHeight }: {
  left: number; top: number; width: number; height: number; scale: number; viewportWidth: number; viewportHeight: number;
}) {
  const { enabled, cellSize } = useMapGridStore();
  const id = useId().replace(/:/g, '');
  if (!enabled || !(scale > 0) || !(viewportWidth > 0 && viewportHeight > 0)) return null;
  const step = cellSize * scale;
  // Avoid subpixel grids and thousands of invisible labels on very large maps.
  const stride = Math.max(1, Math.ceil(4 / step));
  const spacing = step * stride;
  const labelStride = Math.max(stride, Math.ceil(42 / step));
  const x1 = 0, y1 = 0;
  const x2 = viewportWidth, y2 = viewportHeight;
  if (x2 <= x1 || y2 <= y1) return null;
  const columns: { index: number; position: number }[] = [], rows: { index: number; position: number }[] = [];
  for (let index = Math.ceil((x1 - left) / step / labelStride) * labelStride; left + index * step <= x2 && columns.length < 256; index += labelStride) columns.push({ index, position: left + index * step });
  for (let index = Math.ceil((y1 - top) / step / labelStride) * labelStride; top + index * step <= y2 && rows.length < 256; index += labelStride) rows.push({ index, position: top + index * step });
  return <svg data-testid="map-grid-overlay" aria-hidden="true" className="pointer-events-none absolute inset-0 z-10 size-full overflow-hidden" viewBox={`0 0 ${viewportWidth} ${viewportHeight}`} preserveAspectRatio="none">
    <defs><pattern id={`${id}-grid`} x={left} y={top} width={spacing} height={spacing} patternUnits="userSpaceOnUse"><path d={`M ${spacing} 0 H 0 V ${spacing}`} fill="none" stroke="white" strokeOpacity="0.5" strokeWidth="1" /></pattern></defs>
    <rect x={x1} y={y1} width={x2-x1} height={y2-y1} fill={`url(#${id}-grid)`} />
    <g fill="var(--panel, #151b24)" fillOpacity="0.9"><rect x={x1} y={y1} width={x2-x1} height={18} /><rect x={x1} y={y1} width={25} height={y2-y1} /></g>
    <g fill="#e5e7eb" fontSize="10" fontFamily="monospace">
      {columns.filter(item => item.position > x1 + 28).map(item => <text key={`x${item.index}`} x={item.position + 2} y={y1 + 12}>{item.index}</text>)}
      {rows.filter(item => item.position > y1 + 24).map(item => <text key={`y${item.index}`} x={x1 + 3} y={item.position + 3}>{item.index}</text>)}
    </g>
  </svg>;
}
