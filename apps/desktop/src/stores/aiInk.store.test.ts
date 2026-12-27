import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAiInkStore } from './aiInk.store';
import type { AiInkMark } from '@/lib/voice/ai-ink';

function mark(id: string, expiresAt: number): AiInkMark {
  return {
    id, kind: 'stroke', expiresAt,
    points: [[10, 10], [20, 20]], color: '#ff453a', width: 4, alpha: 1,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  useAiInkStore.getState().clear();
});

afterEach(() => {
  useAiInkStore.getState().clear();
  vi.useRealTimers();
});

describe('AI 墨迹存储', () => {
  it('追加标记后按最早过期时间自动清理', () => {
    useAiInkStore.getState().addMarks([mark('a', 1_003_000), mark('b', 1_005_000)]);
    expect(useAiInkStore.getState().marks.map((item) => item.id)).toEqual(['a', 'b']);

    vi.advanceTimersByTime(3_000);
    expect(useAiInkStore.getState().marks.map((item) => item.id)).toEqual(['b']);

    vi.advanceTimersByTime(2_000);
    expect(useAiInkStore.getState().marks).toHaveLength(0);
  });

  it('clear 立即清空并取消清理定时器', () => {
    useAiInkStore.getState().addMarks([mark('a', 1_010_000)]);
    useAiInkStore.getState().clear();
    expect(useAiInkStore.getState().marks).toEqual([]);
    vi.advanceTimersByTime(20_000);
    expect(useAiInkStore.getState().marks).toEqual([]);
  });
});
