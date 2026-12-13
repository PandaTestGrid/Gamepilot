/**
 * 路点列表：每个路点可改名、显隐、锁定、删除；选中行会在画布上高亮。
 * 隐藏/锁定只是画布上的编辑状态（不落盘），切换地图时清空。
 */
import { Eye, EyeOff, Lock, LockOpen, MapPin, Trash2 } from 'lucide-react';
import { type ReactNode } from 'react';

import { type NavWaypoint } from '@/lib/rpc';
import { cn } from '@/lib/utils';

import { NAV_FIELD } from '../../nav-common/navigation-theme';

interface WaypointPanelProps {
  readonly waypoints: readonly NavWaypoint[];
  readonly hiddenIds: ReadonlySet<string>;
  readonly lockedIds: ReadonlySet<string>;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onRename: (id: string, name: string) => void;
  readonly onDelete: (id: string) => void;
  readonly onToggleHidden: (id: string) => void;
  readonly onToggleLocked: (id: string) => void;
}

const ICON_BUTTON =
  'flex size-6 shrink-0 items-center justify-center rounded-sm text-dim hover:bg-raised hover:text-fg focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand';

export function WaypointPanel({
  waypoints,
  hiddenIds,
  lockedIds,
  selectedId,
  onSelect,
  onRename,
  onDelete,
  onToggleHidden,
  onToggleLocked,
}: WaypointPanelProps): ReactNode {
  return (
    <section aria-label="路点列表" data-testid="navigation-waypoints" className="flex min-h-0 flex-1 flex-col bg-canvas">

      <ol className="min-h-0 flex-1 overflow-auto py-1">
        {waypoints.map((point, index) => {
          const hidden = hiddenIds.has(point.id);
          const locked = lockedIds.has(point.id);
          const selected = point.id === selectedId;
          return (
            <li
              key={point.id}
              data-testid={`waypoint-row-${point.id}`}
              className={cn('flex items-center gap-1 px-2 py-0.5', selected && 'bg-active')}
              onClick={() => onSelect(point.id)}
            >
              <MapPin className={cn('size-3 shrink-0', hidden ? 'text-faint' : 'text-dim')} />
              <input
                value={point.name}
                aria-label={`路点名称 ${index + 1}`}
                disabled={locked}
                onFocus={() => onSelect(point.id)}
                onChange={(event) => onRename(point.id, event.target.value)}
                onBlur={(event) => onRename(point.id, event.target.value.trim() || `路点 ${index + 1}`)}
                className={cn(NAV_FIELD, 'h-6 min-w-0 flex-1 border-transparent bg-transparent px-1', hidden && 'text-faint')}
              />
              <button
                type="button"
                aria-label={hidden ? `显示路点 ${index + 1}` : `隐藏路点 ${index + 1}`}
                aria-pressed={hidden}
                title={hidden ? '显示' : '隐藏'}
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleHidden(point.id);
                }}
                className={ICON_BUTTON}
              >
                {hidden ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
              </button>
              <button
                type="button"
                aria-label={locked ? `解锁路点 ${index + 1}` : `锁定路点 ${index + 1}`}
                aria-pressed={locked}
                title={locked ? '解锁' : '锁定'}
                onClick={(event) => {
                  event.stopPropagation();
                  onToggleLocked(point.id);
                }}
                className={ICON_BUTTON}
              >
                {locked ? <Lock className="size-3" /> : <LockOpen className="size-3" />}
              </button>
              <button
                type="button"
                aria-label={`删除路点 ${index + 1}`}
                title="删除"
                onClick={(event) => {
                  event.stopPropagation();
                  onDelete(point.id);
                }}
                className={cn(ICON_BUTTON, 'hover:text-failed')}
              >
                <Trash2 className="size-3" />
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
