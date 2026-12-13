/** 多设备输入锁：后台任务/工作流占用时拒绝 AI 控制。 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { acquireDeviceInput, releaseDeviceInput } from '@/lib/ai/input-guard';
import { agentTasks, runStatus } from '@/lib/rpc';
import { useInputLockStore } from '@/stores/inputLock.store';

vi.mock('@/lib/rpc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/rpc')>();
  return {
    ...actual,
    agentTasks: vi.fn(() => Promise.resolve({ tasks: [] })),
    runStatus: vi.fn(() => Promise.resolve({ deviceId: 'dev', running: false, runningWorkflowRoots: [] })),
  };
});

const tasksMock = vi.mocked(agentTasks);
const statusMock = vi.mocked(runStatus);

describe('设备输入锁', () => {
  beforeEach(() => {
    useInputLockStore.getState().clear();
    tasksMock.mockResolvedValue({ tasks: [] });
    statusMock.mockResolvedValue({ deviceId: 'dev', running: false, runningWorkflowRoots: [] });
  });

  it('空闲时 AI 可以拿到锁，用完释放', async () => {
    await acquireDeviceInput('dev');
    expect(useInputLockStore.getState().ownerOf('dev')?.owner).toBe('agent');
    releaseDeviceInput('dev');
    expect(useInputLockStore.getState().ownerOf('dev')).toBeNull();
  });

  it('后台任务在跑时拒绝', async () => {
    tasksMock.mockResolvedValue({
      tasks: [
        {
          id: 'agent_1',
          name: '挂机',
          deviceId: 'dev',
          status: 'running',
          step: 1,
          total: 10,
        },
      ],
    });
    await expect(acquireDeviceInput('dev')).rejects.toThrow(/后台任务/);
  });

  it('工作流快环在跑时拒绝', async () => {
    statusMock.mockResolvedValue({ deviceId: 'dev', running: true, runningWorkflowRoots: [] });
    await expect(acquireDeviceInput('dev')).rejects.toThrow(/工作流快环/);
  });

  it('旧AI运行仍在释放时，新运行不能重入并抢走锁', async () => {
    await acquireDeviceInput('dev');
    await expect(acquireDeviceInput('dev')).rejects.toThrow(/AI/);
    releaseDeviceInput('dev');
    await expect(acquireDeviceInput('dev')).resolves.toBeUndefined();
    releaseDeviceInput('dev');
  });

  it('手动控制占用时拒绝', async () => {
    useInputLockStore.getState().acquire('dev', 'manual', '手动控制');
    await expect(acquireDeviceInput('dev')).rejects.toThrow(/手动控制/);
  });
});
