import { rpc } from './transport';

export interface LiveVideoStartResult {
  readonly sessionId: string;
}

export interface LiveVideoEventPayload {
  readonly sessionId: string;
  readonly type:
    | 'queued'
    | 'worker_assigned'
    | 'ready'
    | 'audio'
    | 'text'
    | 'user_transcript'
    | 'turn_completed'
    | 'usage'
    | 'interrupted'
    | 'paused'
    | 'resumed'
    | 'tool_call'
    | 'tool_error'
    | 'closed'
    | 'error';
  readonly text?: string;
  readonly endOfTurn?: boolean;
  readonly audioBase64?: string;
  readonly sampleRate?: number;
  readonly encoding?: 'float32le' | 'pcm16le';
  readonly position?: number | null;
  readonly estimatedWaitSeconds?: number | null;
  readonly code?: string;
  readonly message?: string;
  readonly reason?: string | null;
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly arguments?: string;
}

export function liveVideoStart(params: {
  apiKey: string;
  baseUrl: string;
  model: string;
  systemPrompt?: string;
  deviceKind?: string;
}): Promise<LiveVideoStartResult> {
  return rpc('live.video.start', params);
}

export function liveVideoPush(sessionId: string, audioBase64: string, frameBase64: string): Promise<unknown> {
  return rpc('live.video.push', { sessionId, audioBase64, frameBase64 });
}

export function liveVideoInterrupt(sessionId: string): Promise<unknown> {
  return rpc('live.video.interrupt', { sessionId });
}

export function liveVideoToolResult(sessionId: string, toolCallId: string, content: string): Promise<unknown> {
  return rpc('live.video.tool_result', { sessionId, toolCallId, content });
}

export function liveVideoTaskOutcome(sessionId: string, outcome: {
  readonly taskId: string;
  readonly status: 'completed' | 'failed';
  readonly result: string;
}): Promise<unknown> {
  return rpc('live.video.task_outcome', { sessionId, ...outcome });
}

export function liveVideoStop(sessionId: string): Promise<unknown> {
  return rpc('live.video.stop', { sessionId });
}
