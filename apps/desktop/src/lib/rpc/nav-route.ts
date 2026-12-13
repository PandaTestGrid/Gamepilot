/** Route preview: the engine plans one frame with the same code that later steers the run. */
import type { AvoidanceConfig } from './avoidance-types';
import type { DepthBackend } from './depth';
import type { TargetRouteFollow, TargetRouteView } from './nav-target';
import { rpc } from './transport';

export interface RoutePreviewRequest {
  readonly image: string;
  readonly routeFollow: TargetRouteFollow;
  readonly avoidance: { readonly backend: DepthBackend; readonly config: AvoidanceConfig };
  /** Last frame's goal, so the destination does not hop between rows. */
  readonly previousGoal?: readonly [number, number];
}

export const navRoutePreview = (request: RoutePreviewRequest): Promise<TargetRouteView> => rpc<TargetRouteView>('nav.route.preview', { ...request });
