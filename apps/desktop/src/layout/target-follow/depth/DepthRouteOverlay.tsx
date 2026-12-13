import { useId, useMemo } from 'react';
import { routeRibbon, routeSafeClip } from './route-ribbon';
import type { RouteResult } from './route-result';

/** Only renders what the planner computed: the cells it may use, its perspective grid and the route. No independent capture, controls or endpoint placeholders. */
export function DepthRouteOverlay({ route, width, height }: { route: RouteResult; width: number; height: number }) {
  const id = useId().replace(/:/g, '');
  const hasPath = route.status === 'ok' && route.points.length >= 2;
  // Rebuilt only when the route itself changes, not on every parent render.
  const clip = useMemo(() => routeSafeClip(route, width, height), [route, width, height]);
  const ribbon = useMemo(() => hasPath ? routeRibbon(route, width, height) : '', [route, width, height, hasPath]);
  if (!hasPath && !route.grid) return null;
  const start = route.points[0] ?? [0, 1], end = route.points.at(-1) ?? [0, 0];
  return <svg aria-label="深度规划路线" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" className="pointer-events-none absolute inset-0 size-full">
    {clip && <path aria-label="可走区域" d={clip} fill="#22c55e" fillOpacity=".22" />}
    {route.groundMesh && <path aria-label="深度透视地面网格" d={route.groundMesh} transform={`scale(${width} ${height})`} fill="none" stroke="#67dfcd" strokeOpacity=".65" strokeWidth=".7" vectorEffect="non-scaling-stroke" />}
    {route.inferredGroundMesh && <path aria-label="自身遮挡推测地面" d={route.inferredGroundMesh} transform={`scale(${width} ${height})`} fill="none" stroke="#67dfcd" strokeOpacity=".3" strokeDasharray="3 4" strokeWidth=".7" vectorEffect="non-scaling-stroke" />}
    <defs>
      <linearGradient id={`${id}-fade`} gradientUnits="userSpaceOnUse" x1={start[0] * width} y1={start[1] * height} x2={end[0] * width} y2={end[1] * height}>
        <stop offset="0" stopColor="#079eff" stopOpacity=".9" /><stop offset=".6" stopColor="#24baff" stopOpacity=".72" /><stop offset=".85" stopColor="#86ddff" stopOpacity=".35" /><stop offset="1" stopColor="#bcefff" stopOpacity="0" />
      </linearGradient>
      {clip && <clipPath id={`${id}-safe`}><path d={clip} /></clipPath>}
    </defs>
    {hasPath && route.startConnector && <polyline aria-label="自身占位起点连接" points={route.startConnector.map(([x, y]) => `${x * width},${y * height}`).join(' ')} fill="none" stroke="#59caff" strokeWidth={width * .004} strokeOpacity=".65" strokeDasharray="3 4" strokeLinecap="round" />}
    {hasPath && <path aria-label="透视渐淡路线带" d={ribbon} fill={`url(#${id}-fade)`} clipPath={clip ? `url(#${id}-safe)` : undefined} />}

  </svg>;
}
