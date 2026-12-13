export interface AvoidanceConfig {
  /** Omission preserves legacy character masking. */
  maskEnabled?: boolean;
  warningThreshold: number; nearThreshold: number; obstacleRatio: number; roiTop: number; roiBottom: number;
  maskLeft: number; maskRight: number; maskTop: number; maskBottom: number; minValidRatio: number;
}
export const defaultAvoidance: AvoidanceConfig = { warningThreshold: 40, nearThreshold: 25, obstacleRatio: 0.2, roiTop: 0.35, roiBottom: 0.8, maskLeft: 0.38, maskRight: 0.62, maskTop: 0.35, maskBottom: 1, minValidRatio: 0.2 };
export type AvoidanceDecision = 'forward' | 'left' | 'right' | 'lateral_left' | 'lateral_right' | 'stop';
export interface AvoidanceSector { distance: number | null; warningRatio?: number | null; blockedRatio: number | null; validRatio: number }
export interface AvoidanceAnalysis { left: AvoidanceSector; center: AvoidanceSector; right: AvoidanceSector; decision: AvoidanceDecision; reason?: string }
