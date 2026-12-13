/** 地图工作区右栏：路点列表、安全边距/寻路网格、路线规划。 */
import type { NavMap, NavWaypoint } from '@/lib/rpc';
import { RouteToolbar } from './RouteToolbar';
import { WaypointPanel } from './WaypointPanel';
import type { RoutePoseState } from './use-route-pose';

const NUMBER_FIELD = 'h-6 w-14 rounded-sm border border-line bg-canvas px-1 text-badge';
const SECONDARY_BUTTON = 'h-6 rounded-sm border border-line bg-raised px-1.5 text-badge hover:bg-active';

export function WaypointInspector({ map, waypoints, hiddenIds, lockedIds, selectedId, routePose, margin, grid, onMargin, onGrid, locked, scanning, detailsOpen, onDetailsOpen, onAddTool, onSelectTool, onSelect, onRename, onDelete, onToggleHidden, onToggleLocked }: {
  readonly map: NavMap | null;
  readonly waypoints: readonly NavWaypoint[];
  readonly hiddenIds: ReadonlySet<string>;
  readonly lockedIds: ReadonlySet<string>;
  readonly selectedId: string | null;
  readonly routePose: RoutePoseState;
  readonly margin: number;
  readonly grid: number;
  readonly onMargin: (value: number) => void;
  readonly onGrid: (value: number) => void;
  /** Editing walkability replaces route planning. */
  readonly locked: boolean;
  readonly scanning: boolean;
  readonly detailsOpen: boolean;
  readonly onDetailsOpen: (open: boolean) => void;
  readonly onAddTool: () => void;
  readonly onSelectTool: () => void;
  readonly onSelect: (id: string) => void;
  readonly onRename: (id: string, name: string) => void;
  readonly onDelete: (id: string) => void;
  readonly onToggleHidden: (id: string) => void;
  readonly onToggleLocked: (id: string) => void;
}) {
  const integer = (apply: (value: number) => void, min: number, max: number) => (event: { target: { value: string } }) => {
    const value = Number(event.target.value);
    if (Number.isInteger(value) && value >= min && value <= max) apply(value);
  };
  return (
    <aside aria-label="当前步骤工作面" className="flex min-h-0 w-full flex-1 flex-col overflow-hidden border-l border-line bg-canvas">
      <div className="min-h-0 flex-1 overflow-y-auto" data-testid="map-sidebar-scroll">
        <div role="region" aria-label="路点属性">
          <details open={detailsOpen} onToggle={event => onDetailsOpen(event.currentTarget.open)} className="border-t border-line">
            <summary className="h-5 cursor-pointer border-b border-line bg-raised px-2 text-badge leading-5 text-dim hover:text-fg focus-visible:outline focus-visible:outline-brand">路点属性</summary>
            <section data-panel="路点" className="max-h-72 overflow-y-auto">
              {map ? <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-2 py-1 text-badge">
                <label>安全边距 <input aria-label="安全边距" type="number" min={0} max={64} value={margin} className={NUMBER_FIELD} disabled={locked} onChange={integer(onMargin, 0, 64)} /></label>
                <label>寻路网格 <input aria-label="寻路网格" type="number" min={1} max={32} value={grid} className={NUMBER_FIELD} disabled={locked} onChange={integer(onGrid, 1, 32)} /></label>
              </div> : null}
              <div className="flex gap-1 border-b border-line px-2 py-1">
                <button type="button" disabled={scanning} className={`${SECONDARY_BUTTON} text-brand disabled:opacity-40`} onClick={onAddTool}>添加路点</button>
                <button type="button" className={`${SECONDARY_BUTTON} text-dim`} onClick={onSelectTool}>选择路点</button>
              </div>
              {map ? <RouteToolbar hideLocate canPlan={waypoints.length >= 2 && !scanning && !locked} canLocate={false} busy={routePose.busy} routeLength={routePose.route.length} pose={null} onPlan={() => void routePose.plan()} onLocate={() => undefined} onClear={routePose.clear} /> : null}
              {routePose.error ? <p role="alert" className="px-2 text-badge text-failed">{routePose.error}</p> : null}
              {map ? <WaypointPanel
                waypoints={waypoints} hiddenIds={hiddenIds} lockedIds={lockedIds} selectedId={selectedId}
                onSelect={onSelect} onRename={onRename} onDelete={onDelete} onToggleHidden={onToggleHidden} onToggleLocked={onToggleLocked}
              /> : <p role="status" className="p-2 text-badge text-dim">未选择地图</p>}
            </section>
          </details>
        </div>
      </div>
    </aside>
  );
}
