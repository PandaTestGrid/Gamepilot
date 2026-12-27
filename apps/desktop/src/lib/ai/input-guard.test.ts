/** 多设备输入锁：后台任务/工作流占用时拒绝 AI 控制。 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { acquireDeviceInput, releaseDeviceInput } from '@/lib/ai/input-guard';
import { acquireAgentControl, agentTasks, releaseAgentControl, runStatus } from '@/lib/rpc';
import { useInputLockStore } from '@/stores/inputLock.store';

vi.mock('@/lib/rpc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/rpc')>();
  return {
    ...actual,
    acquireAgentControl: vi.fn(() => Promise.resolve({ ok: true })),
    agentTasks: vi.fn(() => Promise.resolve({ tasks: [] })),
    releaseAgentControl: vi.fn(() => Promise.resolve({ ok: true })),
    runStatus: vi.fn(() => Promise.resolve({ deviceId: 'dev', running: false, runningWorkflowRoots: [] })),
  };
});

const tasksMock = vi.mocked(agentTasks);
const statusMock = vi.mocked(runStatus);
const acquireMock = vi.mocked(acquireAgentControl);
const releaseMock = vi.mocked(releaseAgentControl);
const AGENT = 'agent:00000000-0000-4000-8000-000000000001';

describe('设备输入锁', () => {
  beforeEach(() => {
    useInputLockStore.getState().clear();
    tasksMock.mockResolvedValue({ tasks: [] });
    statusMock.mockResolvedValue({ deviceId: 'dev', running: false, runningWorkflowRoots: [] });
    acquireMock.mockClear();
    releaseMock.mockClear();
  });

  it('空闲时 AI 可以拿到锁，用完释放', async () => {
    await acquireDeviceInput('dev', AGENT);
    expect(useInputLockStore.getState().ownerOf('dev')?.owner).toBe('agent');
    expect(acquireMock).toHaveBeenCalledWith('dev', AGENT);
    await releaseDeviceInput('dev', AGENT);
    expect(releaseMock).toHaveBeenCalledWith('dev', AGENT);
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

  it('拒绝时说明是哪份工作流占着设备（定时触发的也在这里显示）', async () => {
    statusMock.mockResolvedValue({
      deviceId: 'dev',
      running: true,
      runningWorkflowRoots: ['/p/王者/自动化', '/p/王者/斗技'],
    });
    await expect(acquireDeviceInput('dev')).rejects.toThrow(/自动化.*斗技/);
  });

  it('旧AI运行仍在释放时，新运行不能重入并抢走锁', async () => {
    await acquireDeviceInput('dev');
    await expect(acquireDeviceInput('dev')).rejects.toThrow(/AI/);
    await releaseDeviceInput('dev', AGENT);
    await expect(acquireDeviceInput('dev')).resolves.toBeUndefined();
    await releaseDeviceInput('dev', AGENT);
  });

  it('手动控制占用时拒绝', async () => {
    useInputLockStore.getState().acquire('dev', 'manual', '手动控制');
    await expect(acquireDeviceInput('dev')).rejects.toThrow(/手动控制/);
  });

  it('引擎拒绝手动接管时不会在前端留下僵尸锁', async () => {
    acquireMock.mockRejectedValueOnce(new Error('用户正在操作设备，AI 不抢占输入'));

    await expect(acquireDeviceInput('dev', AGENT)).rejects.toThrow(/用户正在操作设备/);

    expect(useInputLockStore.getState().ownerOf('dev')).toBeNull();
  });
});
