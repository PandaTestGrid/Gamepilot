import { rpc } from './transport';
import type { NormRect } from '@/types';

export type PerceptionPoint = readonly [number, number];
/** Frozen source image and human-confirmed geometry; never inferred from a contour tip. */
export interface PerceptionSample {
  readonly id: string;
  readonly image: string;
  readonly width: number;
  readonly height: number;
  readonly polygon: readonly PerceptionPoint[];
  readonly center: PerceptionPoint;
  readonly tip: PerceptionPoint;
}
export type PerceptionSampleDraft = Omit<PerceptionSample, 'id'>;
export interface PerceptionTarget {
  readonly id: string;
  readonly name: string;
  readonly samples: readonly PerceptionSample[];
}
export interface PerceptionProfile {
  readonly version: 1;
  readonly revision: number;
  readonly mapId: string | null;
  readonly deviceId?: string;
  readonly roi: NormRect | null;
  readonly activeTargetId: string | null;
  readonly targets: readonly PerceptionTarget[];
}
/** RPC geometry is normalized to the exact returned snapshot (x/width, y/height).
 * The engine matcher uses pixels internally; only the RPC adapter converts it. */
export interface PerceptionCandidate {
  readonly sampleId: string;
  readonly score: number;
  readonly center: PerceptionPoint;
  readonly tip: PerceptionPoint;
  readonly angle: number;
  readonly bbox: NormRect;
}
export interface PerceptionObservation {
  readonly mapId: string | null;
  readonly deviceId?: string;
  readonly profileRevision: number;
  readonly targetId: string | null;
  readonly status: 'unconfigured' | 'not_found' | 'ambiguous' | 'matched';
  readonly image: string;
  readonly filteredImage?: string;
  readonly method?: 'raw_template';
  readonly reason?: string;
  readonly diagnostics?: { readonly referenceArea?: number; readonly foregroundPixels?: number; readonly componentAreas?: readonly number[]; readonly bestScore?: number; readonly minimumScore?: number };
  readonly width: number;
  readonly height: number;
  readonly candidates: readonly PerceptionCandidate[];
  readonly selected?: PerceptionCandidate | null;
}
export type PerceptionScope = string | { readonly deviceId: string };
const context = (scope: PerceptionScope) => typeof scope === 'string' ? { id: scope } : scope;
export const loadNavPerception = (scope: PerceptionScope): Promise<{ profile: PerceptionProfile }> =>
  rpc('nav.perception.load', context(scope));
export const saveNavPerception = (scope: PerceptionScope, expectedRevision: number, profile: PerceptionProfile): Promise<{ profile: PerceptionProfile }> =>
  rpc('nav.perception.save', { ...context(scope), expectedRevision, profile });
export const observeNavPerception = (scope: PerceptionScope, source: { image?: string; deviceId?: string }): Promise<PerceptionObservation> =>
  rpc('nav.perception.observe', { ...context(scope), ...source });
