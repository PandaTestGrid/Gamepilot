/** 地图底栏中的坐标与路点信息；缩放由同栏的查看工具提供。 */
import { type ReactNode } from 'react';
interface MapStatusBarProps {
  readonly cursor: { readonly x: number; readonly y: number } | null;
  readonly waypointCount: number;
}
export function MapStatusBar({ cursor, waypointCount }: MapStatusBarProps): ReactNode {
  return <div aria-label="地图状态" className="flex min-w-0 items-center gap-3 text-badge text-dim">
    {cursor ? <span className="whitespace-nowrap tabular-nums text-fg">{`${Math.round(cursor.x)}, ${Math.round(cursor.y)}`}</span> : null}
    {waypointCount > 0 ? <span className="whitespace-nowrap tabular-nums">{waypointCount} 路点</span> : null}
  </div>;
}
