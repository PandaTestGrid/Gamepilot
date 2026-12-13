import type { GameProfile } from '@/stores/gameProfile.store';
import { rpc } from './transport';
import type { NavFacingConfig } from './nav';
import type { NormRect } from '@/types';
import type { SegmentationRequest } from './segmentation';
import type { AvoidanceAnalysis } from './avoidance-types';
import type { NavFollowConfig } from './nav-follow';
export interface TargetThresholds { readonly minScore: number; readonly ambiguityMargin: number }
export type TargetTrackingPatch = Partial<TargetThresholds> & { readonly excludeRegions?: readonly NormRect[] };
export interface TargetObservation { readonly excludeRegions?: readonly NormRect[]; readonly found: boolean; readonly x?: number; readonly y?: number; readonly score?: number; readonly bbox?: NormRect; readonly reason?: string; readonly candidates?: readonly { readonly bbox: NormRect; readonly score: number }[]; readonly secondScore?: number | null; readonly scoreGap?: number | null; readonly minScore?: number; readonly ambiguityMargin?: number; readonly frameIndex?: number; readonly frameWidth?: number; readonly frameHeight?: number; readonly frameTs?: number }
export interface TargetSnapshot { readonly excludeRegions?: readonly NormRect[]; readonly minScore?: number; readonly ambiguityMargin?: number; readonly heading?: number | null; readonly runId: string; readonly active: boolean; readonly state: string; readonly error: string | null; readonly observation?: TargetObservation | null; readonly avoidance?: TargetAvoidanceReport | null; readonly route?: TargetRouteView | null }
export interface TargetAvoidanceSector { readonly distance: number | null; readonly blockedRatio: number | null; readonly warningRatio: number | null; readonly validRatio: number }
export interface TargetAvoidanceReport { readonly state: string; readonly decision: string | null; readonly reason: string | null; readonly latencyMs: number | null; readonly sectors: Partial<Record<'left' | 'center' | 'right', TargetAvoidanceSector>> }
export interface TargetFollowConfig { readonly excludeRegions?: readonly NormRect[]; readonly minScore?: number; readonly ambiguityMargin?: number; readonly keyboardMapping?: GameProfile; readonly alignmentTest?: boolean; readonly perceptionMapId?: string; readonly facing?: NavFacingConfig; readonly deviceId: string; readonly targetRoi: NormRect; readonly referenceImage?: string; readonly camera?: { readonly roi: NormRect; readonly invertX: boolean; readonly maxStep: number }; readonly joystick: NavFollowConfig['joystick']; readonly calibrated: true; readonly maxSeconds: number; readonly avoidance?: NavFollowConfig['avoidance'] }
export type TargetCenterConfig = Omit<TargetFollowConfig, 'joystick' | 'calibrated'> & { readonly centerOnly: true; readonly continuousCenter?: boolean };
export type TargetMappedFollowConfig = Omit<TargetFollowConfig, 'joystick' | 'camera'> & { readonly keyboardMapping: GameProfile };
/** Everything the engine needs to plan the same route the preview shows. Built from the user's configuration, never defaulted. */
/** Where the walkable ground comes from: the segmentation model, depth geometry alone, or geometry vetoed by the model. */
export type GroundSource = 'segmentation' | 'geometry' | 'fused';
/** Geometry needs no segmentation configuration, so those parts are absent for it. */
export interface TargetRouteFollow { readonly feet: readonly [number, number]; readonly groundSource: GroundSource; readonly segmentation?: SegmentationRouteTemplate; readonly groundClasses?: readonly string[]; readonly blockedClasses?: readonly string[] }
export type SegmentationRouteTemplate = Omit<SegmentationRequest, 'image' | 'targetId'>;
export type TargetForwardOnlyConfig = Omit<TargetFollowConfig, 'joystick' | 'camera' | 'targetRoi'> & { readonly keyboardMapping: GameProfile; readonly forwardOnly: true; readonly routeFollow?: TargetRouteFollow };
/** The route the engine is actually following, as drawn by the preview. */
export interface TargetRouteView {
  readonly status: 'ok' | 'blocked' | 'no_path' | 'invalid'; readonly reason: string;
  readonly goal: readonly [number, number] | null; readonly points: readonly (readonly [number, number])[];
  readonly startConnector: readonly (readonly [number, number])[] | null; readonly perspective: readonly number[] | null;
  readonly grid: { readonly width: number; readonly height: number; readonly data: string } | null;
  /** Perspective grid on the walkable ground, and through the character; SVG paths in image-normalized units, display only. */
  readonly groundMesh: string; readonly inferredGroundMesh: string;
  readonly size: readonly [number, number]; readonly depthSize: readonly [number, number];
  /** Direction keys currently held: dx,dy in {-1,0,1}, screen up is -1. */
  readonly command: readonly [number, number];
  readonly ageMs: number; readonly latencyMs: number;
  /** Where each plan's time went, in ms; cycleMs is the gap since the previous plan (null for the first). */
  /** Why the character is or is not moving right now; null in a preview, which steers nothing. */
  readonly control: { readonly state: string; readonly reason: string | null; readonly routeReason: string | null; readonly latencyMs: number | null } | null;
  readonly timings: { readonly depthMs: number; readonly segmentationMs: number; readonly segmentationWaitMs: number; readonly planMs: number; readonly cycleMs: number | null };
  readonly depthImage: string; readonly avoidanceImage: string; readonly avoidance: AvoidanceAnalysis;
}
export const startTargetFollow = (config: TargetFollowConfig | TargetCenterConfig | TargetMappedFollowConfig | TargetForwardOnlyConfig): Promise<TargetSnapshot> => rpc('nav.target.start', { ...config });
export const statusTargetFollow = (runId: string): Promise<TargetSnapshot> => rpc('nav.target.status', { runId });
export const configureTargetFollow = (runId: string, thresholds: TargetTrackingPatch): Promise<TargetSnapshot> => rpc('nav.target.configure', { runId, ...thresholds });
export const stopTargetFollow = (runId: string): Promise<TargetSnapshot> => rpc('nav.target.stop', { runId });
