/** One-shot streaming call to the engine `ai.chat` RPC (no tools, own request id). */
import {
  aiChat,
  aiChatCancel,
  onEngineNotification,
  type AiChatEventPayload,
  type AiChatStartParams,
} from '@/lib/rpc';

interface PendingCall {
  readonly resolve: (payload: AiChatEventPayload) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly onDelta?: (payload: AiChatEventPayload) => void;
  accumulated: string;
  reasoning: string;
}

const pending = new Map<string, PendingCall>();
let listener: Promise<void> | null = null;

function ensureListener(): Promise<void> {
  listener ??= onEngineNotification((notification) => {
    if (notification.method !== 'ai.chat.event') return;
    const payload = notification.params as unknown as AiChatEventPayload;
    const entry = pending.get(payload.requestId);
    if (!entry) return;
    if (payload.kind === 'delta') {
      entry.accumulated += payload.content ?? '';
      entry.reasoning += payload.reasoning ?? '';
      try {
        entry.onDelta?.(payload);
      } catch (error) {
        entry.reject(error instanceof Error ? error : new Error(String(error)));
        void aiChatCancel(payload.requestId).catch(() => undefined);
      }
      return;
    }
    if (payload.kind === 'done') {
      if (payload.cancelled) {
        entry.reject(new DOMException('已取消', 'AbortError'));
        return;
      }
      clearTimeout(entry.timer);
      pending.delete(payload.requestId);
      entry.resolve({
        ...payload,
        content: payload.content || entry.accumulated,
        reasoning: payload.reasoning || entry.reasoning,
      });
      return;
    }
    if (payload.kind === 'error') {
      clearTimeout(entry.timer);
      pending.delete(payload.requestId);
      entry.reject(new Error(payload.error || '模型请求失败'));
    }
  })
    .then(() => undefined)
    .catch((error: unknown) => {
      listener = null;
      throw error;
    });
  return listener;
}

function newRequestId(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return `automation-${cryptoObj.randomUUID()}`;
  }
  return `automation-${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

export interface ChatOnceOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly onDelta?: (payload: AiChatEventPayload) => void;
}

export async function chatOnce(
  params: Omit<AiChatStartParams, 'requestId'>,
  options: ChatOnceOptions = {},
): Promise<AiChatEventPayload> {
  if (options.signal?.aborted) throw new DOMException('已取消', 'AbortError');
  await ensureListener();
  if (options.signal?.aborted) throw new DOMException('已取消', 'AbortError');
  const requestId = newRequestId();
  const timeoutMs = options.timeoutMs ?? 30_000;
  const done = new Promise<AiChatEventPayload>((resolve, reject) => {
    const cleanup = (): void => {
      clearTimeout(entry.timer);
      pending.delete(requestId);
      options.signal?.removeEventListener('abort', onAbort);
    };
    const entry: PendingCall = {
      resolve: (payload) => {
        cleanup();
        resolve(payload);
      },
      reject: (error) => {
        cleanup();
        reject(error);
      },
      timer: setTimeout(() => {
        entry.reject(new Error('模型响应超时'));
        void aiChatCancel(requestId).catch(() => undefined);
      }, timeoutMs),
      onDelta: options.onDelta,
      accumulated: '',
      reasoning: '',
    };
    const onAbort = (): void => {
      entry.reject(new DOMException('已取消', 'AbortError'));
      void aiChatCancel(requestId).catch(() => undefined);
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    pending.set(requestId, entry);
  });
  // Do not hold cancellation hostage to a slow RPC acknowledgement.
  void aiChat({ ...params, requestId }).then(() => {
    if (options.signal?.aborted || !pending.has(requestId)) {
      void aiChatCancel(requestId).catch(() => undefined);
    }
  }).catch((error: unknown) => {
    pending.get(requestId)?.reject(error instanceof Error ? error : new Error(String(error)));
  });
  return done;
}
