/** RPC for the persistent single-mode timeline and its stored screenshots. */
import { rpc } from './transport';

export interface AutomationHistoryFrame {
  readonly dataUrl: string;
  readonly index: number;
  readonly ts: number;
  readonly width?: number;
  readonly height?: number;
}

export interface AutomationHistoryEventInput {
  readonly kind: string;
  readonly text: string;
  readonly ts?: number;
  readonly frames?: readonly AutomationHistoryFrame[];
}

export interface AutomationHistoryRecallQuery {
  readonly fromTs?: number;
  readonly toTs?: number;
  readonly fromSeq?: number;
  readonly toSeq?: number;
  readonly fromTurn?: number;
  readonly toTurn?: number;
  readonly keyword?: string;
  readonly limit?: number;
  readonly maxFrames?: number;
}

export interface AutomationHistoryRecallEvent {
  readonly id: number;
  readonly kind: string;
  readonly text: string;
  readonly ts: number;
  readonly frames?: readonly { readonly index: number; readonly ts: number; readonly width?: number; readonly height?: number }[];
}

export interface AutomationHistoryRecallResult {
  readonly events: readonly AutomationHistoryRecallEvent[];
  readonly frames: readonly AutomationHistoryFrame[];
  readonly text: string;
}

export function automationHistoryAppend(
  sessionId: string,
  events: readonly AutomationHistoryEventInput[],
): Promise<{ appended: number; lastId: number }> {
  return rpc<{ appended: number; lastId: number }>('automation.history.append', {
    sessionId,
    events,
  });
}

export function automationHistoryRecall(
  sessionId: string,
  query: AutomationHistoryRecallQuery,
): Promise<AutomationHistoryRecallResult> {
  return rpc<AutomationHistoryRecallResult>('automation.history.recall', { sessionId, query });
}
