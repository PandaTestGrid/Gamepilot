/** 本地模型参数：JSON 文本与变量引用由引擎解析，前端原样保存。 */
export const DEFAULT_INFERENCE_PARAMS = {
  component: 'douzero-int8',
  input: '{}',
  output: 'inference_result',
  timeout_ms: 10000,
} as const;
