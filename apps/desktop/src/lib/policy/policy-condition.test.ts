import { describe, expect, it } from 'vitest';

import {
  conditionConfigured,
  conditionItemsOf,
  conditionKeyForRecognizer,
  conditionModeOf,
  conditionParamsOf,
  conditionSummary,
  recognizerLabelOfKey,
  withRecordedRecognizer,
} from '@/lib/policy/policy-condition';

describe('识别条件参数', () => {
  it('多图 items/mode 读写往返', () => {
    const params = { items: [{ key: 'detections.金币' }, { key: 'scores.血量', op: 'le', value: 0.2 }], mode: 'any' };
    const items = conditionItemsOf(params);
    expect(items).toEqual([
      { key: 'detections.金币', op: 'exists' },
      { key: 'scores.血量', op: 'le', value: 0.2 },
    ]);
    expect(conditionModeOf(params)).toBe('any');
    expect(conditionParamsOf(items, 'any')).toEqual({
      items: [{ key: 'detections.金币' }, { key: 'scores.血量', op: 'le', value: 0.2 }],
      mode: 'any',
    });
  });

  it('兼容旧的单键写法：读成单图，写回新形状', () => {
    expect(conditionItemsOf({ key: 'detections.金币', op: 'exists' })).toEqual([
      { key: 'detections.金币', op: 'exists' },
    ]);
    expect(conditionModeOf({ key: 'detections.金币', op: 'exists' })).toBe('single');
    expect(conditionParamsOf([{ key: 'detections.金币', op: 'exists' }], 'single')).toEqual({
      items: [{ key: 'detections.金币' }],
    });
  });

  it('单图不写 mode；多图才写 且/或', () => {
    expect(conditionParamsOf([{ key: 'detections.A', op: 'exists' }], 'single')).toEqual({
      items: [{ key: 'detections.A' }],
    });
    expect(conditionParamsOf([{ key: 'detections.A', op: 'exists' }], 'all')).toEqual({
      items: [{ key: 'detections.A' }],
    });
  });

  it('识别器名与黑板键互转；普通键不算识别器', () => {
    expect(recognizerLabelOfKey('detections.金币')).toBe('金币');
    expect(recognizerLabelOfKey('scores.血条')).toBe('血条');
    expect(recognizerLabelOfKey('hp')).toBe('');
    expect(conditionKeyForRecognizer('金币')).toBe('detections.金币');
  });

  it('录制回填：写到指定槽位，保持 且/或 形态', () => {
    expect(withRecordedRecognizer({ items: [{ key: '' }], mode: 'all' }, 0, '金币')).toEqual({
      items: [{ key: 'detections.金币' }],
    });
    expect(withRecordedRecognizer({ items: [{ key: 'detections.A' }], mode: 'any' }, 1, 'B')).toEqual({
      items: [{ key: 'detections.A' }, { key: 'detections.B' }],
      mode: 'any',
    });
  });

  it('配置状态与摘要', () => {
    expect(conditionConfigured({ items: [{ key: 'detections.金币' }] })).toBe(true);
    expect(conditionConfigured({ items: [{ key: '' }] })).toBe(false);
    expect(conditionSummary({ items: [{ key: 'detections.金币' }] })).toBe('识别到 金币');
    expect(conditionSummary({ items: [{ key: 'detections.金币' }, { key: 'detections.血条' }], mode: 'all' })).toBe(
      '识别到 金币 且 血条',
    );
    expect(conditionSummary({ items: [{ key: 'detections.金币' }, { key: 'detections.血条' }], mode: 'any' })).toBe(
      '识别到 金币 或 血条',
    );
    expect(conditionSummary({ items: [] })).toBe('未选识别器');
  });
});
