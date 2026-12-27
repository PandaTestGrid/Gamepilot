/** stop_workflow_run：停掉设备上真正在跑的工作流，没有在跑时不能误取消定时排期。 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { executeToolCall } from '@/lib/ai/agent-tool-exec';
import { runStatus, runStop } from '@/lib/rpc';
import { useDeviceStore } from '@/stores/device.store';

vi.mock('@/lib/rpc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  runStatus: vi.fn(),
  runStop: vi.fn(),
}));

const stopCall = {
  id: 'c1',
  type: 'function' as const,
  function: { name: 'stop_workflow_run', arguments: '{}' },
};

beforeEach(() => {
  vi.clearAllMocks();
  useDeviceStore.setState({ activeId: 'dev' });
  vi.mocked(runStop).mockResolvedValue({ running: false });
});

describe('stop_workflow_run', () => {
  it('停掉设备上所有在跑的工作流，不只是当前打开的那份', async () => {
    vi.mocked(runStatus).mockResolvedValue({
      deviceId: 'dev',
      running: true,
      runningWorkflowRoots: ['/p/王者/自动化', '/p/王者/斗技'],
    });

    const outcome = await executeToolCall(stopCall, 'full');

    expect(runStop).toHaveBeenCalledTimes(2);
    expect(runStop).toHaveBeenCalledWith('dev', '/p/王者/自动化');
    expect(runStop).toHaveBeenCalledWith('dev', '/p/王者/斗技');
    expect(outcome.content).toContain('自动化');
    expect(outcome.content).toContain('斗技');
  });

  it('没有运行中的工作流时不调用 run.stop（避免取消定时排期）', async () => {
    vi.mocked(runStatus).mockResolvedValue({
      deviceId: 'dev',
      running: false,
      runningWorkflowRoots: [],
    });

    const outcome = await executeToolCall(stopCall, 'full');

    expect(runStop).not.toHaveBeenCalled();
    expect(outcome.content).toContain('没有运行中的工作流');
  });
});
