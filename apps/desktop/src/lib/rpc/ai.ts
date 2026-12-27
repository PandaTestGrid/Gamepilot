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
  /** 推理等级；不传 = 跟随服务端，`off` = 关闭思考 */
  readonly reasoningEffort?: string;
  /** 设备直控：流式动作、非流式 JSON 验收、无思考补答或后台预热前缀。省略时保留原会话协议。 */
  readonly automationMode?: 'fast' | 'reflect' | 'rescue' | 'prefill';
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

export interface AiSttParams {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  /** `auto` / `openai` / `deepseek` / `chat`（多模态对话模型听音频）/ `local`（本机 ONNX） */
  readonly protocol?: string;
  readonly language?: string;
  /** 16-bit 单声道 WAV 的 base64；引擎不落盘 */
  readonly audioBase64: string;
}

export interface AiSttResult {
  readonly text: string;
  readonly protocol: string;
  readonly model: string;
  readonly ms: number;
}

export function aiStt(params: AiSttParams): Promise<AiSttResult> {
  return rpc<AiSttResult>('ai.stt', params as unknown as Record<string, unknown>);
}

export interface AiSttLocalModel {
  readonly spec: string;
  readonly installed: boolean;
  readonly sizeBytes: number;
  readonly downloadedBytes: number;
}

export interface AiSttLocalStatus {
  readonly models: readonly AiSttLocalModel[];
  readonly runtimeAvailable: boolean;
}

export interface AiSttLocalInstallResult {
  readonly started: boolean;
  readonly installed?: boolean;
  readonly installing?: boolean;
}

export function aiSttLocalStatus(): Promise<AiSttLocalStatus> {
  return rpc<AiSttLocalStatus>('ai.stt.local.status', {});
}

export function aiSttLocalInstall(spec: string): Promise<AiSttLocalInstallResult> {
  return rpc<AiSttLocalInstallResult>('ai.stt.local.install', { spec });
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
