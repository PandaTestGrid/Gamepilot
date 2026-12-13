import { ZoomIn, ZoomOut, Scan, ShieldCheck } from 'lucide-react';
import { MapEditorIconButton, MapEditorDivider } from './MapEditorIconButton';
import { MapGridControls } from '../canvas/MapGridOverlay';
import { WALKABILITY_COLORS } from './walkability-editor-logic';

/** Shared by standalone canvases and the synchronized multi-view workspace. */
export function WalkabilityCanvasControls({ width, height, scale, disabled, hideLegend = false, onZoomOut, onZoomIn, onFit }: {
  readonly width: number; readonly height: number; readonly scale: number; readonly disabled: boolean;
  readonly hideLegend?: boolean; readonly onZoomOut: () => void; readonly onZoomIn: () => void; readonly onFit: () => void;
}) {
  return <div role="group" aria-label="蒙版画布底栏" className="flex shrink-0 items-center gap-4 overflow-x-auto whitespace-nowrap border-t border-line px-3 py-1 text-badge text-dim">
    {!hideLegend && <div role="group" aria-label="通行状态图例" className="flex shrink-0 items-center gap-4">
      {([2, 1, 0] as const).map((value, index) => <span key={value} className="flex items-center gap-1"><span className="size-2 rounded-sm" style={{ background: WALKABILITY_COLORS[value] }} />{['可通行', '阻挡', '未知'][index]}</span>)}
    </div>}
    <div role="group" aria-label="画布显示控制" className="ml-auto flex shrink-0 items-center gap-2">
      <MapEditorIconButton icon={ZoomOut} label="缩小" disabled={disabled} onClick={onZoomOut} />
      <span className="font-mono tabular-nums">{Math.round(scale * 100)}%</span>
      <MapEditorIconButton icon={ZoomIn} label="放大" disabled={disabled} onClick={onZoomIn} />
      <MapEditorIconButton icon={Scan} label="适合窗口" disabled={disabled} onClick={onFit} /><MapEditorDivider />
      <MapGridControls editable />
      <span className="font-mono tabular-nums">{width} × {height} px</span>
      <span className="inline-flex items-center gap-1" title="手工标记已保护"><ShieldCheck className="size-3" aria-hidden="true" /><span className="sr-only">手工标记已保护</span></span>
    </div>
  </div>;
}
