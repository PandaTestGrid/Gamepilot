/** 本地即时命令绕过模型，直接开始/停止/查询当前工作流。 */
import { waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aiChat, runStart, runStatus, runStop } from '@/lib/rpc';
import { useChatStore } from '@/stores/chat.store';
import { useDeviceStore } from '@/stores/device.store';

vi.mock('@/lib/ai/agent-tools', () => ({
  AGENT_TOOLS: [],
  agentToolsForDevice: vi.fn(() => []),
  buildAgentContext: vi.fn(),
  executeToolCall: vi.fn(),
  hasActiveHold: vi.fn(() => false),
  releaseActiveHold: vi.fn(() => Promise.resolve(null)),
  toolControlsDevice: vi.fn(() => false),
  toolNeedsInputLock: vi.fn(() => false),
}));
vi.mock('@/lib/ai/input-guard', () => ({
  acquireDeviceInput: vi.fn(),
  releaseDeviceInput: vi.fn(),
}));
vi.mock('@/lib/rpc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  aiChat: vi.fn(() => Promise.resolve({ requestId: 'test' })),
  aiChatCancel: vi.fn(() => Promise.resolve({ cancelled: true })),
  onEngineNotification: vi.fn(() => Promise.resolve(() => undefined)),
  runStatus: vi.fn(),
  runStart: vi.fn(() => Promise.resolve({ running: true })),
  runStop: vi.fn(() => Promise.resolve({ running: false })),
}));

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  useChatStore.setState({
    messages: [],
    history: [],
    permission: 'full',
    subtask: null,
    activeRequestId: null,
    streamingId: null,
    busy: false,
  });
  useDeviceStore.setState({ activeId: 'dev-1' });
});

describe('会话即时命令', () => {
  it('「运行」直接启动当前工作流，不请求模型', async () => {
    vi.mocked(runStatus).mockResolvedValue({
      deviceId: 'dev-1',
      running: false,
      runningWorkflowRoots: [],
    });

    useChatStore.getState().send('运行');

    await waitFor(() => expect(useChatStore.getState().messages.at(-1)?.text).toBe('已开始运行当前工作流'));
    expect(runStart).toHaveBeenCalledWith('dev-1');
    expect(aiChat).not.toHaveBeenCalled();
    expect(useChatStore.getState().busy).toBe(false);
  });

  it('「停止」停掉设备上所有运行中的工作流', async () => {
    vi.mocked(runStatus).mockResolvedValue({
      deviceId: 'dev-1',
      running: true,
      runningWorkflowRoots: ['/p/王者/自动化', '/p/王者/斗技'],
    });

    useChatStore.getState().send('停止');

    await waitFor(() => expect(useChatStore.getState().messages.at(-1)?.text).toContain('已停止工作流'));
    expect(runStop).toHaveBeenCalledWith('dev-1', '/p/王者/自动化');
    expect(runStop).toHaveBeenCalledWith('dev-1', '/p/王者/斗技');
    expect(aiChat).not.toHaveBeenCalled();
  });
});
