/**
 * 识别条件的参数读写（纯逻辑）。
 *
 * 条件叶子在界面上就是「识别器图片」：内部存成黑板键 `detections.<识别器>`。
 * 引擎 v2 支持一张或多张图：
 *
 *   { "items": [{ "key": "detections.金币" }, ...], "mode": "all" | "any" }
 *
 * 旧写法 `{ key, op, value }` 仍可读（迁移时按单图处理）。
 */
import { POLICY_COMPARE_OPS, type PolicyCompareOp } from './policy-model';

export interface PolicyConditionItem {
  readonly key: string;
  readonly op: PolicyCompareOp;
  readonly value?: unknown;
}

/** 界面上的三种形态：单图 / 且 / 或（单图不落盘 mode） */
export type PolicyConditionMode = 'single' | 'all' | 'any';

const RECOGNIZER_CHANNELS = new Set(['detections', 'scores']);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asOp(value: unknown, fallback: PolicyCompareOp): PolicyCompareOp {
  return typeof value === 'string' && (POLICY_COMPARE_OPS as readonly string[]).includes(value)
    ? (value as PolicyCompareOp)
    : fallback;
}

function itemOf(raw: unknown): PolicyConditionItem | null {
  const data = asRecord(raw);
  if (!data) {
    return null;
  }
  const key = typeof data.key === 'string' ? data.key.trim() : '';
  const item: PolicyConditionItem = { key, op: asOp(data.op, 'exists') };
  if (data.value !== undefined) {
    return { ...item, value: data.value };
  }
  return item;
}

/** 参数 → 条件项（兼容旧的单键写法；空项保留，界面要显示"还没选"的槽位）。 */
export function conditionItemsOf(params: Readonly<Record<string, unknown>>): PolicyConditionItem[] {
  const rawItems = params.items;
  if (Array.isArray(rawItems)) {
    const items: PolicyConditionItem[] = [];
    for (const raw of rawItems) {
      const item = itemOf(raw);
      if (item) {
        items.push(item);
      }
    }
    return items;
  }
  const key = typeof params.key === 'string' ? params.key.trim() : '';
  if (!key) {
    return [];
  }
  const item: PolicyConditionItem = { key, op: asOp(params.op, 'eq') };
  return params.value === undefined ? [item] : [{ ...item, value: params.value }];
}

/** 界面形态：≤1 张图就是单图；多张看落盘的 mode。 */
export function conditionModeOf(params: Readonly<Record<string, unknown>>): PolicyConditionMode {
  const items = conditionItemsOf(params);
  if (items.length <= 1) {
    return 'single';
  }
  return params.mode === 'any' ? 'any' : 'all';
}

/** 条件项 → 参数（只写引擎认识的新形状）。 */
export function conditionParamsOf(
  items: readonly PolicyConditionItem[],
  mode: PolicyConditionMode,
): Record<string, unknown> {
  const cleaned = items.map((item) => {
    const out: Record<string, unknown> = { key: item.key };
    if (item.op !== 'exists') {
      out.op = item.op;
    }
    if (item.value !== undefined) {
      out.value = item.value;
    }
    return out;
  });
  const params: Record<string, unknown> = { items: cleaned };
  if (mode !== 'single' && cleaned.length > 1) {
    params.mode = mode;
  }
  return params;
}

/** 黑板键里的识别器名；不是识别器通道时返回空串。 */
export function recognizerLabelOfKey(key: string): string {
  const text = key.trim();
  const dot = text.indexOf('.');
  if (dot <= 0) {
    return '';
  }
  const channel = text.slice(0, dot);
  const label = text.slice(dot + 1);
  return label && RECOGNIZER_CHANNELS.has(channel) ? label : '';
}

/** 识别器名 → 识别条件的黑板键。 */
export function conditionKeyForRecognizer(label: string): string {
  return `detections.${label.trim()}`;
}

/** 条件是否已经选了至少一张图（没有空键）。 */
export function conditionConfigured(params: Readonly<Record<string, unknown>>): boolean {
  const items = conditionItemsOf(params);
  return items.length > 0 && items.every((item) => item.key.length > 0);
}

/** 卡片的单行摘要：「识别到 金币 且 血条」。 */
export function conditionSummary(params: Readonly<Record<string, unknown>>): string {
  const items = conditionItemsOf(params);
  if (items.length === 0) {
    return '未选识别器';
  }
  const labels = items.map((item) => recognizerLabelOfKey(item.key) || item.key);
  if (items.length === 1) {
    return `识别到 ${labels[0]}`;
  }
  const join = conditionModeOf(params) === 'any' ? ' 或 ' : ' 且 ';
  return `识别到 ${labels.join(join)}`;
}

/** 录到一个识别器后，把它写进第 slot 个条件槽位（保持当前 且/或 形态）。 */
export function withRecordedRecognizer(
  params: Readonly<Record<string, unknown>>,
  slot: number,
  label: string,
): Record<string, unknown> {
  const items = [...conditionItemsOf(params)];
  while (items.length <= slot) {
    items.push({ key: '', op: 'exists' });
  }
  items[slot] = { key: conditionKeyForRecognizer(label), op: 'exists' };
  const multi = items.length > 1;
  const mode: PolicyConditionMode = multi && params.mode === 'any' ? 'any' : multi ? 'all' : 'single';
  return conditionParamsOf(items, mode);
}
