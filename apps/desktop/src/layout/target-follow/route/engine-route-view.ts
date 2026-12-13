import type { DepthEstimate } from '@/lib/rpc/depth';
import type { TargetRouteView } from '@/lib/rpc/nav-target';
import type { RouteResult } from '../depth/route-result';

/** Depth older than this is never acted on (engine MAX_DEPTH_AGE). */
export const DEPTH_MAX_AGE_MS = 800;

/** A route older than this is no longer what the character is being steered by. */
export const ENGINE_ROUTE_MAX_AGE_MS = 2500;

export interface EngineFrame {
  /** Same shape the local preview renders, filled from the engine's frame. */
  readonly depth: DepthEstimate;
  readonly route: RouteResult;
  readonly fresh: boolean;
}

function decodeGrid(grid: NonNullable<TargetRouteView['grid']>): RouteResult['grid'] {
  const binary = atob(grid.data);
  const safe = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) safe[i] = binary.charCodeAt(i);
  return safe.length === grid.width * grid.height ? { width: grid.width, height: grid.height, safe } : undefined;
}

/** The engine already planned and is steering by this route; the UI only draws it. */
export function engineFrame(view: TargetRouteView): EngineFrame {
  const points = view.points.map(([x, y]) => [x, y] as [number, number]);
  const grid = view.grid ? decodeGrid(view.grid) : undefined;
  const route: RouteResult = {
    status: view.status, reason: view.reason, points,
    ...(view.goal ? { goal: [view.goal[0], view.goal[1]] as [number, number] } : {}),
    ...(view.startConnector ? { startConnector: view.startConnector.map(([x, y]) => [x, y] as [number, number]) } : {}),
    ...(view.perspective ? { perspective: [...view.perspective] } : {}),
    ...(grid ? { grid } : {}),
    ...(view.groundMesh ? { groundMesh: view.groundMesh } : {}),
    ...(view.inferredGroundMesh ? { inferredGroundMesh: view.inferredGroundMesh } : {}),
  };
  const depth: DepthEstimate = {
    width: view.depthSize[0], height: view.depthSize[1], depth: '', image: view.depthImage,
    avoidanceImage: view.avoidanceImage, avoidance: view.avoidance, model: 'engine',
    imageWidth: view.size[0], imageHeight: view.size[1],
  };
  return { depth, route, fresh: view.ageMs <= ENGINE_ROUTE_MAX_AGE_MS };
}

/**
 * One sentence on why the character is not moving, or null when it is. Without it a drawn
 * route next to a motionless character looks like a bug rather than a stated reason.
 */
export function controlSummary(view: TargetRouteView): string | null {
  const control = view.control;
  if (!control) return null;
  switch (control.state) {
    case 'route': return view.command[0] === 0 && view.command[1] === 0 ? '路线上没有可前进的方向' : null;
    case 'awaiting_depth': return '等待深度和分割结果';
    case 'stale_depth': return `不前进：深度已过期（延迟 ${control.latencyMs ?? '?'} ms，上限 ${DEPTH_MAX_AGE_MS} ms）`;
    case 'no_route': return `不前进：${control.routeReason || '没有可走的路线'}`;
    default: return `不前进：${control.state}`;
  }
}
