/** Segmentation previews are inference-only and never issue device input. */
import { rpc } from './transport';

export type SegmentationMode = 'yoloe' | 'semantic';
export type SegmentationRect = [number, number, number, number];
export interface SegmentationPrompt { label: string; text: string }
export interface SegmentationExample { label: string; rect: SegmentationRect; image?: string }
export interface SegmentationModel { id: string; label: string; mode: SegmentationMode; present: boolean }
export interface SegmentationStatus {
  available: boolean; mode: SegmentationMode; model: string; models: SegmentationModel[];
  runtime: { state: 'ready' | 'unavailable' | 'busy' | 'error'; python: string | null; provider: string; reason?: string; textPrompts?: boolean };
}
/** Semantic only: walkable classes are summed into one group before the decision. */
export interface SegmentationWalkable {
  classes: string[]; floor?: number; ratio?: number; frames?: number; key?: string; hole?: number; connected?: boolean;
}
export interface SegmentationRequest {
  image: string; targetId: string; mode: SegmentationMode; model?: string;
  textPrompts: SegmentationPrompt[]; examples: SegmentationExample[]; conf: number;
  exclusions?: SegmentationRect[]; walkable?: SegmentationWalkable;
}
export interface SegmentationEstimate {
  targetId: string; width: number; height: number; maskImage: string;
  empty?: boolean;
  ms: number; provider: string; classes: { label: string; color?: string; purpose?: string; pixels?: number }[];
}
// Preview and depth-route share one engine worker. Serialize at their common
// boundary, including status/bootstrap and release, not inside individual views.
let pending: Promise<unknown> = Promise.resolve();
function serial<T>(operation: () => Promise<T>): Promise<T> {
  const next = pending.catch(() => undefined).then(operation);
  pending = next;
  return next;
}
export const segmentationStatus = (mode: SegmentationMode = 'yoloe', model?: string) => serial(() => rpc<SegmentationStatus>('segmentation.status', { mode, model }));
export const segmentationEstimate = (request: SegmentationRequest) => serial(() => rpc<SegmentationEstimate>('segmentation.estimate', { ...request }));
export const segmentationRelease = () => serial(() => rpc<{ released: boolean }>('segmentation.release'));
