/**
 * 识别设置：默认值、清洗。识别只走「定位器 + 分类器」。纯函数，不碰 React 与设备。
 *
 * recognizer 本身无效时只丢弃它，不让整份设置作废；旧版本留下的 mode / fallbackToTemplates 等字段直接忽略。
 */
import type { RecognizerImgsz, RecognizerSettings, Settings } from './sdk';

export const IMGSZ_CHOICES: readonly RecognizerImgsz[] = [640, 800, 960, 1280];
export const MIN_CONFIDENCE_RANGE = { min: 0.5, max: 1, step: 0.01 } as const;
export const MIN_MARGIN_RANGE = { min: 0, max: 0.5, step: 0.01 } as const;

export function defaultRecognizer(): RecognizerSettings {
  return {
    minConfidence: 0.6,
    minMargin: 0.1,
    imgsz: 960,
  };
}

function modelName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = value.trim();
  return name && name.length <= 256 && !/[/\\:]/.test(name) ? name : undefined;
}

function bounded(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
}

/** 非对象返回 undefined（保持旧设置原样）；对象则逐字段清洗，缺省/非法字段回到默认值。 */
export function sanitizeRecognizer(value: unknown): RecognizerSettings | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const defaults = defaultRecognizer();
  const locatorModel = modelName(raw.locatorModel);
  const classifierModel = modelName(raw.classifierModel);
  return {
    ...(locatorModel ? { locatorModel } : {}),
    ...(classifierModel ? { classifierModel } : {}),
    minConfidence: bounded(
      raw.minConfidence,
      MIN_CONFIDENCE_RANGE.min,
      MIN_CONFIDENCE_RANGE.max,
      defaults.minConfidence,
    ),
    minMargin: bounded(raw.minMargin, MIN_MARGIN_RANGE.min, MIN_MARGIN_RANGE.max, defaults.minMargin),
    imgsz: IMGSZ_CHOICES.find((size) => size === raw.imgsz) ?? defaults.imgsz,
  };
}

/** 生效的识别设置（没有保存过就是默认值）。 */
export function recognizerOf(settings: Pick<Settings, 'recognizer'>): RecognizerSettings {
  return settings.recognizer ?? defaultRecognizer();
}

/** 分类器识别缺什么；齐了返回空串。 */
export function classifierProblem(settings: Pick<Settings, 'recognizer'>): string {
  const { locatorModel, classifierModel } = recognizerOf(settings);
  if (!locatorModel) return '请先选择定位器模型';
  if (!classifierModel) return '请先选择分类器模型';
  return '';
}
