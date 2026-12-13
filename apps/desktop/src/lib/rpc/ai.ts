/**
 * AI 会话语义（OpenAI 兼容接口，代理到引擎 `ai.*` RPC）。
 *
 * 模型配置由界面保存并随请求传入；引擎不落盘 Key。
 * 消息内容既可以是字符串，也可以是 OpenAI 多模态数组（截图给模型看）。
 */
import { rpc } from './transport';

export type AiChatContent = string | ReadonlyArray<Record<string, unknown>>;

export interface AiChatMessageParam {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content?: AiChatContent | null;
  readonly tool_call_id?: string;
  readonly tool_calls?: readonly AiChatToolCall[];
}

export interface AiChatToolCall {
  readonly id: string;
  readonly type: 'function';
  readonly function: { readonly name: string; readonly arguments: string };
}

export interface AiChatStartParams {
  readonly requestId: string;
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  readonly messages: readonly AiChatMessageParam[];
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly tools?: readonly unknown[];
  readonly toolChoice?: string;
}

export function aiChat(params: AiChatStartParams): Promise<{ requestId: string }> {
  return rpc<{ requestId: string }>('ai.chat', params as unknown as Record<string, unknown>);
}

export function aiChatCancel(requestId: string): Promise<{ cancelled: boolean }> {
  return rpc<{ cancelled: boolean }>('ai.chat.cancel', { requestId });
}

export function aiListModels(params: { baseUrl: string; apiKey: string }): Promise<{ models: string[] }> {
  return rpc<{ models: string[] }>('ai.models', params);
}

/** 引擎 `ai.chat.event` 通知的 payload（流式增量 / 结束 / 错误）。 */
export interface AiChatEventPayload {
  readonly requestId: string;
  readonly kind: 'delta' | 'done' | 'error';
  readonly content?: string;
  readonly reasoning?: string;
  readonly error?: string;
  readonly finishReason?: string | null;
  readonly usage?: Record<string, unknown> | null;
  readonly cancelled?: boolean;
  readonly toolCalls?: readonly AiChatToolCall[];
}
