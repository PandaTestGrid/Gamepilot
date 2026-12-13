import { rpc } from './transport';
import type { NavProcessing } from './nav';

export type WalkabilityState = 0 | 1 | 2;
export interface WalkabilityPoint { readonly x: number; readonly y: number }
type OperationBase = { readonly state: WalkabilityState; readonly source?: 'manual' | 'ai' };
export interface WalkabilityFilterConfig {
  readonly medianRadius: number; readonly openRadius: number; readonly closeRadius: number;
  readonly minWalkableArea: number; readonly minBlockedArea: number; readonly fillHoleArea: number; readonly erodeRadius: number;
}
export type WalkabilityOperation = { readonly kind: 'filter'; readonly config: WalkabilityFilterConfig; readonly region?: {x:number;y:number;width:number;height:number} } | OperationBase & (
  | { readonly kind: 'rect'; readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  | { readonly kind: 'stroke'; readonly points: readonly WalkabilityPoint[]; readonly radius: number }
  | { readonly kind: 'polygon'; readonly points: readonly WalkabilityPoint[] }
);
export interface WalkabilityCandidate {
  readonly processing?: NavProcessing;
  readonly walkableThreshold?: number;
  readonly region?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
}
export interface WalkabilityDraft {
  readonly operations: readonly WalkabilityOperation[];
  readonly candidate?: WalkabilityCandidate;
}
export interface WalkabilitySnapshot {
  readonly mapId: string;
  readonly revision: number;
  readonly saved: boolean;
  readonly width: number;
  readonly height: number;
  readonly binaryPreview?: string;
  readonly preview: string;
  readonly previewWidth: number;
  readonly previewHeight: number;
  readonly mask: string;
  readonly manualLocks: string;
  readonly encoding: 'png-gray-0-1-2';
  readonly counts: { readonly unknown: number; readonly blocked: number; readonly walkable: number };
}
export interface WalkabilityRegionImage {
  readonly mapId: string; readonly image: string; readonly width: number; readonly height: number;
  readonly region: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly maskRevision: number;
}
export const loadWalkabilityRegion = (id: string, region?: { x: number; y: number; width: number; height: number }) =>
  rpc<WalkabilityRegionImage>('nav.walkability.region', { id, ...(region ? { region } : {}), maxSide: 1600 });
export const loadWalkability = (id: string) => rpc<WalkabilitySnapshot>('nav.walkability.load', { id, includeRaster: false });
export const previewWalkability = (id: string, revision: number, draft: WalkabilityDraft) =>
  rpc<WalkabilitySnapshot>('nav.walkability.preview', { id, revision, ...draft, includeRaster: false });
export const saveWalkability = (id: string, revision: number, draft: WalkabilityDraft) =>
  rpc<WalkabilitySnapshot>('nav.walkability.save', { id, revision, ...draft, includeRaster: false });
