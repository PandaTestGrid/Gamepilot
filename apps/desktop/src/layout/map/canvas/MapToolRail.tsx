/**
 * 左栏工具面板（仿编辑器工具面板）：独立容器 + 两列图标网格，和右侧面板用同一套样式。
 */
import { Camera, Compass, Eye, EyeOff, MapPin, MousePointer2, Pipette, ScanLine, SlidersHorizontal } from 'lucide-react';
import { type ReactNode } from 'react';

import { cn } from '@/lib/utils';
import { VIEWPORT_TOOL_BUTTON, VIEWPORT_TOOL_BUTTON_ON, VIEWPORT_TOOL_GROUP } from '@/layout/shell/viewport-tool-style';

import { MAP_RAIL_TOOLS, MAP_TOOL_LABEL, type MapRailTool } from './map-tool';

interface MapToolRailProps {
  readonly viewport?: boolean;
  readonly tool: MapRailTool;
  /** 没有地图时，除「截图」外的工具都点不了。 */
  readonly hasMap: boolean;
  readonly showWaypoints: boolean;
  readonly onTool: (tool: MapRailTool) => void;
  readonly onToggleWaypoints: () => void;
  readonly processingTools?: ReactNode;
  readonly onEditWalkability?: () => void;
  readonly walkabilityDisabled?: boolean;
}

const TOOL_ICON = {
  select: MousePointer2,
  waypoint: MapPin,
  color: Pipette,
  facing: Compass,
  screenshot: Camera,
  capture: ScanLine,
  processing: SlidersHorizontal,
} as const;

const BUTTON =
  'flex size-7 items-center justify-center rounded-sm border border-transparent text-dim hover:bg-raised hover:text-fg disabled:cursor-not-allowed disabled:opacity-35';
const BUTTON_ON = 'border-brand bg-active text-fg';

export function MapToolRail({ tool, hasMap, showWaypoints, onTool, onToggleWaypoints, processingTools, onEditWalkability, walkabilityDisabled = false, viewport = false }: MapToolRailProps): ReactNode {
  return (
    <aside
      aria-label="工具"
      className={viewport ? cn('pointer-events-auto flex max-w-full flex-wrap items-center gap-1', VIEWPORT_TOOL_GROUP) : 'flex w-10 shrink-0 flex-col items-center gap-1 border-r border-line bg-panel p-1'}
      onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onMouseUp={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}
    >
      <div className={viewport ? 'flex items-center gap-0.5' : 'grid w-full grid-cols-1 gap-0.5'}>
        {MAP_RAIL_TOOLS.map((item) => {
          const Icon = TOOL_ICON[item];
          return (
            <button
              key={item}
              type="button"
              aria-pressed={tool === item}
              aria-label={MAP_TOOL_LABEL[item]}
              title={MAP_TOOL_LABEL[item]}
              onClick={() => onTool(item)}
              disabled={!hasMap && item !== 'screenshot' && item !== 'capture'}
              className={cn(viewport ? VIEWPORT_TOOL_BUTTON : BUTTON, tool === item && (viewport ? VIEWPORT_TOOL_BUTTON_ON : BUTTON_ON))}
            >
              <Icon className="size-3.5" />
            </button>
          );
        })}
      </div>

      {onEditWalkability ? <button type="button" aria-label="编辑通行区域" title="编辑通行区域" disabled={!hasMap || walkabilityDisabled} className={viewport ? VIEWPORT_TOOL_BUTTON : BUTTON} onClick={onEditWalkability}><ScanLine className="size-3.5" /></button> : null}
      {processingTools}
      <span className={viewport ? 'h-4 w-px bg-line' : 'h-px w-full bg-line'} />

      <div className={viewport ? 'flex items-center gap-0.5' : 'grid w-full grid-cols-1 gap-0.5'}>
        <button
          type="button"
          aria-pressed={showWaypoints}
          aria-label="显示路点"
          title="显示路点"
          onClick={onToggleWaypoints}
          disabled={!hasMap}
          className={cn(viewport ? VIEWPORT_TOOL_BUTTON : BUTTON, !showWaypoints && 'text-faint')}
        >
          {showWaypoints ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
        </button>
      </div>
    </aside>
  );
}