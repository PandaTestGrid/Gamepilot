/** Explicitly calibrated, device-bound route following. No RPC here runs automatically. */
import type { AvoidanceConfig, AvoidanceAnalysis } from './avoidance-types';
import { rpc } from './transport';
import type { DepthBackend } from './depth';
import type { NavCell, NavFacingConfig } from './nav';
import type { NormRect } from '@/types';

export interface NavFollowTracking {
  readonly roi: NormRect;
  readonly scale: number;
  readonly anchor: readonly [number, number];
  readonly rotating: false;
  readonly minScore: number;
}
export interface NavFollowConfig {
  readonly avoidance?: { readonly backend: DepthBackend; readonly config: AvoidanceConfig };
  readonly tracking: NavFollowTracking;
  readonly joystick: { readonly center: readonly [number, number]; readonly radius: number };
  readonly follow: {
    readonly tolerance: number;
    readonly lookahead: number;
    readonly stuckSeconds: number;
    readonly maxSeconds: number;
    readonly steeringMode: 'north-up' | 'camera-relative';
    readonly directionOffset: number;
  };
}
export interface NavFollowSnapshot {
  readonly avoidance?: AvoidanceAnalysis | null;
  readonly avoidanceState?: string | null;
  readonly runId: string;
  readonly state: string;
  readonly error: string | null;
  readonly pose: { readonly x: number; readonly y: number; readonly score: number } | null;
  readonly targetIndex: number;
  readonly distance: number | null;
  readonly elapsedMs: number;
  readonly active: boolean;
}
export interface NavFollowProbe {
  readonly found: boolean;
  readonly x?: number;
  readonly y?: number;
  readonly score?: number;
  /** Additive failure detail; unknown values remain compatible with newer engines. */
  readonly reason?: string;
  readonly frameTs?: number;
  readonly frameAgeMs?: number;
  readonly diagnostics?: { readonly bestScore?: number | null; readonly runnerUpScore?: number | null; readonly scoreMargin?: number | null; readonly minScore?: number; readonly requiredMargin?: number; readonly maskPixels?: number; readonly textureStd?: number };
}
export function probeNavFollow(deviceId: string, id: string, tracking: NavFollowTracking): Promise<NavFollowProbe> {
  return rpc<NavFollowProbe>('nav.follow.probe', { deviceId, id, tracking });
}
export function startNavFollow(input: NavFollowConfig & { readonly deviceId: string; readonly id: string; readonly route: readonly NavCell[]; readonly facing?: NavFacingConfig; readonly calibrated: true; readonly maskRevision?: number; readonly margin?: number }): Promise<NavFollowSnapshot> {
  return rpc<NavFollowSnapshot>('nav.follow.start', { ...input });
}
export function statusNavFollow(runId: string): Promise<NavFollowSnapshot> { return rpc<NavFollowSnapshot>('nav.follow.status', { runId }); }
export function pauseNavFollow(runId: string, paused: boolean): Promise<NavFollowSnapshot> { return rpc<NavFollowSnapshot>('nav.follow.pause', { runId, paused }); }
export function stopNavFollow(runId: string): Promise<NavFollowSnapshot> { return rpc<NavFollowSnapshot>('nav.follow.stop', { runId }); }
