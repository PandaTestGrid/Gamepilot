/**
 * 切工作流/切工作区前的保存钩子：注册、并行 flush、单个失败不阻塞。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flushWorkflowSaves, registerWorkflowSaveFlush } from '@/lib/workflow/workflow-save-flush';

describe('切目录前的保存钩子', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
      cleanup();
    }
  });

  it('flush 会调用所有注册的编辑器，并等待它们完成', async () => {
    const first = vi.fn(() => Promise.resolve());
    const second = vi.fn(() => Promise.resolve());
    cleanups.push(registerWorkflowSaveFlush(first), registerWorkflowSaveFlush(second));

    await flushWorkflowSaves();

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('注销后不再调用', async () => {
    const flusher = vi.fn(() => Promise.resolve());
    const unregister = registerWorkflowSaveFlush(flusher);
    unregister();

    await flushWorkflowSaves();

    expect(flusher).not.toHaveBeenCalled();
  });

  it('某个编辑器保存失败时继续切走，不把切换整体卡死', async () => {
    const broken = vi.fn(() => Promise.reject(new Error('磁盘不可写')));
    const healthy = vi.fn(() => Promise.resolve());
    cleanups.push(registerWorkflowSaveFlush(broken), registerWorkflowSaveFlush(healthy));

    await expect(flushWorkflowSaves()).resolves.toBeUndefined();
    expect(healthy).toHaveBeenCalledTimes(1);
  });
});
