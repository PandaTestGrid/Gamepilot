import { defaultAvoidance, type AvoidanceConfig } from '@/lib/rpc/avoidance-types';

/** Validate partial wire configuration without materializing the optional legacy-default flag. */
export function validateAvoidanceConfig(config: unknown): AvoidanceConfig {
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('avoidance 必须是对象');
  const next = { ...defaultAvoidance };
  for (const [key, value] of Object.entries(config)) {
    if (key === 'maskEnabled') {
      if (typeof value !== 'boolean') throw new Error('avoidance.maskEnabled 必须是布尔值');
      next.maskEnabled = value;
      continue;
    }
    if (!Object.hasOwn(defaultAvoidance, key)) throw new Error('avoidance 包含未知配置项');
    const numericKey = key as Exclude<keyof AvoidanceConfig, 'maskEnabled'>;
    const high = key === 'nearThreshold' || key === 'warningThreshold' ? 100 : 1;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > high) {
      throw new Error(`avoidance.${key} 必须是 0..${high} 范围内的有限数字`);
    }
    next[numericKey] = value;
  }
  for (const [low, high] of [['maskLeft', 'maskRight'], ['maskTop', 'maskBottom'], ['roiTop', 'roiBottom']] as const) {
    if (next[low] >= next[high]) throw new Error(`avoidance.${low} 必须小于 ${high}`);
  }
  if (next.warningThreshold < next.nearThreshold) throw new Error('avoidance.warningThreshold 必须大于等于 nearThreshold');
  for (const key of ['obstacleRatio', 'minValidRatio'] as const) {
    if (next[key] <= 0) throw new Error(`avoidance.${key} 必须大于 0`);
  }
  return next;
}

/** Keep paired bounds ordered before sending any preview request. */
export function updateAvoidanceConfig<K extends keyof AvoidanceConfig>(config: AvoidanceConfig, key: K, value: AvoidanceConfig[K]): AvoidanceConfig {
  const next = { ...config, [key]: value };
  for (const [low, high] of [['maskLeft', 'maskRight'], ['maskTop', 'maskBottom'], ['roiTop', 'roiBottom']] as const) {
    next[low] = Math.max(0, Math.min(.99, next[low]));
    next[high] = Math.max(.01, Math.min(1, next[high]));
    if (next[low] >= next[high]) {
      if (key === high) next[low] = Math.max(0, next[high] - .01);
      else next[high] = Math.min(1, next[low] + .01);
    }
  }
  if (next.warningThreshold < next.nearThreshold) {
    if (key === 'warningThreshold') next.nearThreshold = next.warningThreshold;
    else next.warningThreshold = next.nearThreshold;
  }
  return validateAvoidanceConfig(next);
}
