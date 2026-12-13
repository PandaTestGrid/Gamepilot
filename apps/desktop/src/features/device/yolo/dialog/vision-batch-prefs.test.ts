import { beforeEach, expect, it, vi } from 'vitest';
import {
  DEFAULT_VISION_BATCH_PREFS,
  loadVisionBatchPrefs,
  saveVisionBatchPrefs,
  VISION_BATCH_PREFS_KEY,
} from './vision-batch-prefs';

beforeEach(() => {
  window.localStorage.clear();
});

it('默认 3 并发 + 视觉模型引擎', () => {
  expect(loadVisionBatchPrefs()).toEqual(DEFAULT_VISION_BATCH_PREFS);
  expect(loadVisionBatchPrefs()).toEqual({ concurrency: 3, engine: 'vision' });
});

it('写入后可以读回，并发夹在 1–16', () => {
  saveVisionBatchPrefs({ concurrency: 100, engine: 'yoloe' });
  expect(JSON.parse(window.localStorage.getItem(VISION_BATCH_PREFS_KEY) ?? 'null')).toEqual({
    concurrency: 16,
    engine: 'yoloe',
  });
  expect(loadVisionBatchPrefs()).toEqual({ concurrency: 16, engine: 'yoloe' });
});

it('坏 JSON、未知引擎、非法并发都退回可用值', () => {
  window.localStorage.setItem(VISION_BATCH_PREFS_KEY, '{not json');
  expect(loadVisionBatchPrefs()).toEqual(DEFAULT_VISION_BATCH_PREFS);
  window.localStorage.setItem(
    VISION_BATCH_PREFS_KEY,
    JSON.stringify({ concurrency: 0, engine: 'nope' }),
  );
  expect(loadVisionBatchPrefs()).toEqual({ concurrency: 1, engine: 'vision' });
  window.localStorage.setItem(
    VISION_BATCH_PREFS_KEY,
    JSON.stringify({ concurrency: '9', engine: 'yoloe' }),
  );
  expect(loadVisionBatchPrefs()).toEqual({ concurrency: 3, engine: 'yoloe' });
});

it('localStorage 写失败（隐私模式/配额满）不抛异常', () => {
  const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('denied');
  });
  expect(() => saveVisionBatchPrefs({ concurrency: 3, engine: 'vision' })).not.toThrow();
  spy.mockRestore();
});
