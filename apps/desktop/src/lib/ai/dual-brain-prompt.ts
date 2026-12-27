/** Shared session event and verification types. */
export type DualBrainTimelineKind = 'user' | 'assistant' | 'tool_call' | 'tool_result' | 'slow' | 'system';
export type DualBrainDecisionKind = 'plan' | 'verify' | 'complete' | 'none';

export interface DualBrainTimelineEntry {
  readonly at: number;
  readonly kind: DualBrainTimelineKind;
  readonly text: string;
}

export interface DualBrainDecision {
  readonly decision: DualBrainDecisionKind;
  readonly taskCompleted: boolean;
  readonly nextStep: string;
  readonly reason: string;
}
