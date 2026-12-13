/**
 * 游戏操作模型语义（GameScaling 等「帧 → 动作」策略模型），代理到引擎 `action.predict`。
 *
 * 配置由界面保存并随请求传入；引擎只拼消息并请求 OpenAI 兼容端点，不落盘 Key。
 * 图片是 base64（不带 `data:` 前缀），历史项是「当时的帧 + 当时执行的动作」。
 */
import { rpc } from './transport';

export interface ActionHistoryItem {
  readonly image: string;
  readonly action: string;
}

export interface ActionPredictParams {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
  /** `llamacpp`（当前服务，以 user 结尾）| `vllm`（末尾 assistant 预填 + 扩展参数） */
  readonly mode: 'llamacpp' | 'vllm';
  readonly system: string;
  readonly history: readonly ActionHistoryItem[];
  readonly image: string;
  readonly temperature?: number;
  readonly maxTokens?: number;
}

export function predictAction(params: ActionPredictParams): Promise<{ content: string }> {
  return rpc<{ content: string }>('action.predict', params as unknown as Record<string, unknown>);
}
