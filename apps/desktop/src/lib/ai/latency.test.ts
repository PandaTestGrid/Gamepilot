import { beforeEach, describe, expect, it } from 'vitest';

import { loadTimings, recordTiming } from '@/lib/ai/latency';

beforeEach(() => {
  window.localStorage.clear();
});

describe('AI 会话耗时埋点', () => {
  it('按 JSONL 追加并可读回', () => {
    recordTiming('model', 321.4, 'deepseek-v4-flash');
    recordTiming('tool', 5, 'tap_screen');

    expect(loadTimings()).toEqual([
      expect.objectContaining({ kind: 'model', ms: 321, label: 'deepseek-v4-flash' }),
      expect.objectContaining({ kind: 'tool', ms: 5, label: 'tap_screen' }),
    ]);
  });

  it('只保留最近 200 条', () => {
    for (let index = 0; index < 205; index += 1) {
      recordTiming('tool', index, String(index));
    }
    const entries = loadTimings();
    expect(entries).toHaveLength(200);
    expect(entries[0]?.label).toBe('5');
  });
});
