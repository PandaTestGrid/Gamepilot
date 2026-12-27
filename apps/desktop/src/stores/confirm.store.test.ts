import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  confirmAction,
  dismissAllConfirmations,
  useConfirmStore,
} from '@/stores/confirm.store';

afterEach(() => {
  dismissAllConfirmations();
  vi.useRealTimers();
});

describe('确认弹窗 store', () => {
  it('按顺序显示，回答 true/false 后切换到下一个', async () => {
    const first = confirmAction({ title: 'A', message: 'a' });
    const second = confirmAction({ title: 'B', message: 'b' });

    expect(useConfirmStore.getState().prompt?.title).toBe('A');
    useConfirmStore.getState().answer(true);
    await expect(first).resolves.toBe(true);
    expect(useConfirmStore.getState().prompt?.title).toBe('B');

    useConfirmStore.getState().answer(false);
    await expect(second).resolves.toBe(false);
    expect(useConfirmStore.getState().prompt).toBeNull();
  });

  it('超时默认拒绝', async () => {
    vi.useFakeTimers();
    const pending = confirmAction({ title: 'T', message: 't', timeoutMs: 1000 });

    vi.advanceTimersByTime(1000);

    await expect(pending).resolves.toBe(false);
    expect(useConfirmStore.getState().prompt).toBeNull();
  });

  it('AbortSignal 取消等待并关闭弹窗', async () => {
    const controller = new AbortController();
    const pending = confirmAction({ title: 'C', message: 'c' }, controller.signal);

    controller.abort();

    await expect(pending).resolves.toBe(false);
    expect(useConfirmStore.getState().prompt).toBeNull();
  });
});
