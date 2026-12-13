/**
 * 顶栏的路线与定位操作：规划路线、定位角色，并显示必要结果（格数、坐标）。
 */
import { type ReactNode } from 'react';

import { type NavPose } from '@/lib/rpc';
import { cn } from '@/lib/utils';

interface RouteToolbarProps {
  readonly canPlan: boolean;
  readonly canLocate: boolean;
  readonly hideLocate?: boolean;
  readonly busy: boolean;
  readonly routeLength: number;
  readonly pose: NavPose | null;
  readonly onPlan: () => void;
  readonly onLocate: () => void;
  readonly onClear: () => void;
}

const BUTTON =
  'h-6 shrink-0 rounded-sm border border-line bg-raised px-1.5 text-badge text-dim hover:bg-active hover:text-fg focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-40';

export function RouteToolbar({
  canPlan,
  canLocate,
  hideLocate = false,
  busy,
  routeLength,
  pose,
  onPlan,
  onLocate,
  onClear,
}: RouteToolbarProps): ReactNode {
  const hasRoute = routeLength > 0;
  return (
    <div className="flex flex-wrap items-center gap-1 bg-canvas px-2 py-1" aria-label="路线规划">
      <button type="button" onClick={onPlan} disabled={!canPlan || busy} className={BUTTON}>
        规划路线
      </button>
      {!hideLocate ? <button type="button" onClick={onLocate} disabled={!canLocate || busy} className={BUTTON}>
        定位
      </button> : null}
      {hasRoute ? (
        <span className="text-badge tabular-nums text-fg" data-testid="nav-route-length">
          {routeLength} 格
        </span>
      ) : null}
      {pose ? (
        <span
          className={cn('text-badge tabular-nums', pose.found ? 'text-fg' : 'text-failed')}
          data-testid="nav-pose-result"
        >
          {pose.found && pose.x !== undefined && pose.y !== undefined
            ? `${Math.round(pose.x)}, ${Math.round(pose.y)}`
            : '未定位'}
        </span>
      ) : null}
      {hasRoute || pose ? (
        <button type="button" onClick={onClear} className={BUTTON} aria-label="清除路线与定位">
          清除
        </button>
      ) : null}
    </div>
  );
}