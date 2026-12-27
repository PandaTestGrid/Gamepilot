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
  dualBrain?: boolean;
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

/** Push a fresh screenshot independently of the one-second audio unit (Google Live). */
export function liveVideoPushFrame(sessionId: string, frameBase64: string): Promise<{ pushed: boolean }> {
  return rpc<{ pushed: boolean }>('live.video.push_frame', { sessionId, frameBase64 });
}

/** Internal slow-brain guidance for the realtime fast brain. */
export function liveVideoBrainNotice(
  sessionId: string,
  content: string,
  noticeId?: string,
): Promise<unknown> {
  return rpc('live.video.brain_notice', {
    sessionId,
    content,
    ...(noticeId ? { noticeId } : {}),
  });
}

/** Image and source sequence/timestamp are encoded from the same immutable engine frame. */
export interface LiveTargetRect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

export function liveVideoFrame(deviceId: string, afterIndex?: number, afterTs?: number): Promise<{ image: string; index: number; ts: number; target?: LiveTargetRect | null }> {
  return rpc('live.video.frame', { deviceId, afterIndex, afterTs, timeoutMs: 400 });
}

export function liveVideoTarget(deviceId: string): Promise<{ target: LiveTargetRect | null }> {
  return rpc('live.video.target', { deviceId });
}

/** Send a typed goal to the same realtime fast brain as microphone input. */
export function liveVideoInstruction(sessionId: string, text: string, frameBase64?: string): Promise<unknown> {
  return rpc('live.video.instruction', { sessionId, text, ...(frameBase64 ? { frameBase64 } : {}) });
}

export function liveVideoContinue(sessionId: string, frameBase64: string, prompt: string): Promise<unknown> {
  return rpc('live.video.continue', { sessionId, frameBase64, prompt });
}

export function liveVideoStop(sessionId: string): Promise<unknown> {
  return rpc('live.video.stop', { sessionId });
}
