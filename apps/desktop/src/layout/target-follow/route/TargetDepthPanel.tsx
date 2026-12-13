import { DepthPreview } from '../depth/DepthPreview';
import type { DepthBackend } from '@/lib/rpc/depth';
import type { GroundSource, TargetRouteView } from '@/lib/rpc/nav-target';
import type { AvoidanceConfig } from '@/lib/rpc/avoidance-types';

/** Dock content only: its stable host is positioned by the workspace. */
export function TargetDepthPanel({ deviceId, active, disabled, avoidanceConfig, onAvoidanceConfigChange, backend, onBackendChange, feetMarker, onFeetChange, engine, groundSource }: {
  readonly deviceId: string;
  readonly active: boolean;
  readonly disabled: boolean;
  readonly avoidanceConfig?: AvoidanceConfig;
  readonly onAvoidanceConfigChange?: (config: AvoidanceConfig) => void;
  readonly backend?: DepthBackend;
  readonly onBackendChange?: (backend: DepthBackend) => void;
  readonly feetMarker?: readonly [number, number] | null;
  readonly onFeetChange?: (feet: readonly [number, number]) => void;
  /** Defined only while the engine follows a route; null until its first plan lands. */
  readonly engine?: TargetRouteView | null;
  readonly groundSource?: GroundSource;
}) {
  return <section aria-label="深度预览面板" className="flex min-h-0 min-w-0 flex-1 flex-col bg-canvas">
    <DepthPreview deviceId={deviceId} active={active && !disabled} avoidanceConfig={avoidanceConfig} onAvoidanceConfigChange={onAvoidanceConfigChange} backend={backend} onBackendChange={onBackendChange} feetMarker={feetMarker} onFeetChange={onFeetChange} engine={engine} groundSource={groundSource} />
  </section>;
}
