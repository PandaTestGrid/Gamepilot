/**
 * AI 会话的推理等级（思考强度）。
 *
 * `auto` = 不发任何参数，跟随服务端默认；`off` = 关闭思考；
 * 其余等级由引擎按兼容协议转成 `reasoning_effort` / `thinking` 参数。
 */
export type ReasoningEffort = 'auto' | 'off' | 'low' | 'medium' | 'high' | 'xhigh';

export interface ReasoningEffortOption {
  readonly value: ReasoningEffort;
  readonly label: string;
}

export const REASONING_EFFORT_OPTIONS: readonly ReasoningEffortOption[] = [
  { value: 'auto', label: '默认' },
  { value: 'off', label: '关闭' },
  { value: 'low', label: '低' },
  { value: 'medium', label: '中' },
  { value: 'high', label: '高' },
  { value: 'xhigh', label: '极高' },
];

export function normalizeReasoningEffort(value: unknown): ReasoningEffort {
  return REASONING_EFFORT_OPTIONS.some((option) => option.value === value)
    ? (value as ReasoningEffort)
    : 'auto';
}

export function reasoningEffortLabel(value: ReasoningEffort | undefined): string {
  const effort = normalizeReasoningEffort(value);
  return REASONING_EFFORT_OPTIONS.find((option) => option.value === effort)?.label ?? '默认';
}
