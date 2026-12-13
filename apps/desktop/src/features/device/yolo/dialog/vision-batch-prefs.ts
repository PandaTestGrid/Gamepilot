import { clampConcurrency } from './use-vision-batch';

/** AI 标注批量设置的本地记忆：并发数与引擎（纯前端偏好，失败就当没保存）。 */
export const VISION_BATCH_PREFS_KEY = 'gamepilot.vision-batch.v1';

export type VisionBatchEngine = 'vision' | 'yoloe';

export interface VisionBatchPrefs {
  readonly concurrency: number;
  readonly engine: VisionBatchEngine;
}

export const DEFAULT_VISION_BATCH_PREFS: VisionBatchPrefs = { concurrency: 3, engine: 'vision' };

function isEngine(value: unknown): value is VisionBatchEngine {
  return value === 'vision' || value === 'yoloe';
}

/** 读不到 / 格式不对 / 越界都退回默认值，绝不让界面因坏数据打不开。 */
export function loadVisionBatchPrefs(): VisionBatchPrefs {
  try {
    const raw = window.localStorage.getItem(VISION_BATCH_PREFS_KEY);
    if (!raw) return DEFAULT_VISION_BATCH_PREFS;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return DEFAULT_VISION_BATCH_PREFS;
    const record = parsed as { concurrency?: unknown; engine?: unknown };
    return {
      concurrency:
        typeof record.concurrency === 'number'
          ? clampConcurrency(record.concurrency)
          : DEFAULT_VISION_BATCH_PREFS.concurrency,
      engine: isEngine(record.engine) ? record.engine : DEFAULT_VISION_BATCH_PREFS.engine,
    };
  } catch {
    return DEFAULT_VISION_BATCH_PREFS;
  }
}

export function saveVisionBatchPrefs(prefs: VisionBatchPrefs): void {
  try {
    window.localStorage.setItem(
      VISION_BATCH_PREFS_KEY,
      JSON.stringify({ concurrency: clampConcurrency(prefs.concurrency), engine: prefs.engine }),
    );
  } catch {
    /* 隐私模式 / 配额满：记忆失败不影响本次使用。 */
  }
}
