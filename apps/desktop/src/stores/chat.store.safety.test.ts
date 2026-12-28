/** 全局急停通知：正在跑的 AI 会话要立刻取消，不能继续发工具调用。 */
import { waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildAgentContext, executeToolCall } from '@/lib/ai/agent-tools';
import { aiChat, aiChatCancel } from '@/lib/rpc';
import { useAiAgentStore } from '@/stores/aiAgent.store';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';
import { dismissAllConfirmations, useConfirmStore } from '@/stores/confirm.store';
import { useDeviceStore } from '@/stores/device.store';
import { useDryRunStore } from '@/stores/dryRun.store';

const { handlers } = vi.hoisted(() => ({
  handlers: [] as Array<(notification: { method: string; params: Record<string, unknown> }) => void>,
}));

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
  onEngineNotification: vi.fn(
    (handler: (notification: { method: string; params: Record<string, unknown> }) => void) => {
      handlers.push(handler);
      return Promise.resolve(() => undefined);
    },
  ),
}));

const MODEL = {
  id: 'm1',
  label: 'Test',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: 'sk-test',
  model: 'deepseek-v4-flash',
  reasoningEffort: 'auto' as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  dismissAllConfirmations();
  useChatStore.setState({
    messages: [],
    history: [],
    permission: 'full',
    subtask: null,
    activeRequestId: null,
    streamingId: null,
    busy: false,
  });
  useAiAgentStore.setState({ maxToolTurns: 8 });
  useAiModelsStore.setState({ models: [MODEL], activeId: MODEL.id });
  useDeviceStore.setState({ activeId: 'dev-1' });
  useDryRunStore.setState({ enabled: false, markers: {} });
  vi.mocked(buildAgentContext).mockResolvedValue('system');
});

afterEach(async () => {
  dismissAllConfirmations();
  useChatStore.getState().cancel();
  await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
});

describe('会话急停', () => {
  it('收到 safety.stop 后取消正在进行的模型请求', async () => {
    useChatStore.getState().send('你好');
    const requestId = await waitFor(() => {
      const id = useChatStore.getState().activeRequestId;
      expect(id).toBeTruthy();
      return id as string;
    });
    expect(handlers).toHaveLength(1);

    handlers[0]?.({ method: 'safety.stop', params: { reason: 'esc2', stopped: {} } });

    await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
    expect(useChatStore.getState().activeRequestId).toBeNull();
    expect(vi.mocked(aiChatCancel)).toHaveBeenCalledWith(requestId);
    expect(useChatStore.getState().messages.every((message) => !message.streaming)).toBe(true);
  });

  it('空闲时收到 safety.stop 不发取消请求', async () => {
    useChatStore.getState().send('你好');
    await waitFor(() => expect(useChatStore.getState().activeRequestId).toBeTruthy());
    useChatStore.getState().cancel();
    await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
    vi.mocked(aiChatCancel).mockClear();

    handlers[0]?.({ method: 'safety.stop', params: { reason: 'esc2', stopped: {} } });

    expect(aiChatCancel).not.toHaveBeenCalled();
  });

  it('手动接管引擎输入后立即取消当前 AI 会话', async () => {
    useChatStore.getState().send('走两步');
    const requestId = await waitFor(() => {
      const id = useChatStore.getState().activeRequestId;
      expect(id).toBeTruthy();
      return id as string;
    });

    handlers[0]?.({
      method: 'safety.interrupt',
      params: { reason: 'manual_input', deviceId: 'dev-1', takenOver: [] },
    });

    await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
    expect(aiChatCancel).toHaveBeenCalledWith(requestId);
  });

  it('引擎回 cancelled 的 done 后不再继续执行工具', async () => {
    useChatStore.getState().send('你好');
    const requestId = await waitFor(() => {
      const id = useChatStore.getState().activeRequestId;
      expect(id).toBeTruthy();
      return id as string;
    });

    useChatStore.getState().handleEvent({
      requestId,
      kind: 'done',
      cancelled: true,
      content: '一半',
      toolCalls: [
        { id: 'call-1', type: 'function', function: { name: 'tap_screen', arguments: '{}' } },
      ],
    });

    await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
    expect(executeToolCall).not.toHaveBeenCalled();
  });

  it('危险工具先弹确认，拒绝后不执行并回给模型失败结果', async () => {
    useChatStore.setState({ permission: 'control' });
    useChatStore.getState().send('启动后台任务');
    const requestId = await waitFor(() => {
      const id = useChatStore.getState().activeRequestId;
      expect(id).toBeTruthy();
      return id as string;
    });

    useChatStore.getState().handleEvent({
      requestId,
      kind: 'done',
      toolCalls: [
        {
          id: 'call-write',
          type: 'function',
          function: { name: 'run_background_task', arguments: '{}' },
        },
      ],
    });

    await waitFor(() => expect(useConfirmStore.getState().prompt?.title).toBe('确认 AI 操作'));
    expect(executeToolCall).not.toHaveBeenCalled();
    useConfirmStore.getState().answer(false);

    await waitFor(() =>
      expect(
        useChatStore
          .getState()
          .messages.some(
            (message) => message.tool?.name === 'run_background_task' && message.error?.includes('拒绝'),
          ),
      ).toBe(true),
    );
    expect(executeToolCall).not.toHaveBeenCalled();
  });

  it('完全权限下危险工具直接执行，不弹确认', async () => {
    vi.mocked(executeToolCall).mockResolvedValueOnce({ content: '已覆盖', label: '覆盖工作流' });
    useChatStore.getState().send('覆盖工作流');
    const requestId = await waitFor(() => {
      const id = useChatStore.getState().activeRequestId;
      expect(id).toBeTruthy();
      return id as string;
    });

    useChatStore.getState().handleEvent({
      requestId,
      kind: 'done',
      toolCalls: [
        {
          id: 'call-write',
          type: 'function',
          function: { name: 'write_workflow', arguments: '{"steps":[]}' },
        },
      ],
    });

    await waitFor(() => expect(executeToolCall).toHaveBeenCalled());
    expect(useConfirmStore.getState().prompt).toBeNull();
  });

  it('控制权限下会被拒绝的工作流工具不弹确认', async () => {
    useChatStore.setState({ permission: 'control' });
    vi.mocked(executeToolCall).mockRejectedValueOnce(new Error('当前是「控制」权限：write_workflow 会被拒绝'));
    useChatStore.getState().send('覆盖工作流');
    const requestId = await waitFor(() => {
      const id = useChatStore.getState().activeRequestId;
      expect(id).toBeTruthy();
      return id as string;
    });

    useChatStore.getState().handleEvent({
      requestId,
      kind: 'done',
      toolCalls: [
        {
          id: 'call-write',
          type: 'function',
          function: { name: 'write_workflow', arguments: '{"steps":[]}' },
        },
      ],
    });

    await waitFor(() =>
      expect(
        useChatStore
          .getState()
          .messages.some(
            (message) => message.tool?.name === 'write_workflow' && message.error?.includes('控制'),
          ),
      ).toBe(true),
    );
    expect(useConfirmStore.getState().prompt).toBeNull();
  });

  it('允许确认后才执行工具', async () => {
    useChatStore.setState({ permission: 'control' });
    vi.mocked(executeToolCall).mockResolvedValue({ content: '已启动', label: '后台任务' });
    useChatStore.getState().send('启动后台任务');
    const requestId = await waitFor(() => {
      const id = useChatStore.getState().activeRequestId;
      expect(id).toBeTruthy();
      return id as string;
    });

    useChatStore.getState().handleEvent({
      requestId,
      kind: 'done',
      toolCalls: [
        {
          id: 'call-write',
          type: 'function',
          function: { name: 'run_background_task', arguments: '{}' },
        },
      ],
    });
    await waitFor(() => expect(useConfirmStore.getState().prompt?.title).toBe('确认 AI 操作'));

    useConfirmStore.getState().answer(true);

    await waitFor(() => expect(executeToolCall).toHaveBeenCalled());
  });

  it('首次发送截图前确认外发；拒绝时不发下一轮模型请求', async () => {
    useChatStore.setState({ permission: 'control' });
    vi.mocked(executeToolCall).mockResolvedValue({
      content: '截图完成',
      label: '截图',
      image: 'data:image/jpeg;base64,AAAA',
    });
    useChatStore.getState().send('看看画面');
    const requestId = await waitFor(() => {
      const id = useChatStore.getState().activeRequestId;
      expect(id).toBeTruthy();
      return id as string;
    });

    useChatStore.getState().handleEvent({
      requestId,
      kind: 'done',
      toolCalls: [
        {
          id: 'call-shot',
          type: 'function',
          function: { name: 'capture_screen', arguments: '{}' },
        },
      ],
    });

    await waitFor(() =>
      expect(useConfirmStore.getState().prompt?.title).toContain('允许发送画面'),
    );
    useConfirmStore.getState().answer(false);

    await waitFor(() =>
      expect(
        useChatStore
          .getState()
          .messages.some(
            (message) => message.role === 'assistant' && message.error?.includes('未允许把画面'),
          ),
      ).toBe(true),
    );
    expect(aiChat).toHaveBeenCalledTimes(1);
  });

  it('演练模式下设备点击只标出落点，不执行工具', async () => {
    useDryRunStore.setState({ enabled: true, markers: {} });
    useChatStore.getState().send('点一下');
    const requestId = await waitFor(() => {
      const id = useChatStore.getState().activeRequestId;
      expect(id).toBeTruthy();
      return id as string;
    });

    useChatStore.getState().handleEvent({
      requestId,
      kind: 'done',
      toolCalls: [
        {
          id: 'call-tap',
          type: 'function',
          function: { name: 'tap_screen', arguments: '{"x":0.5,"y":0.25}' },
        },
      ],
    });

    await waitFor(() =>
      expect(useChatStore.getState().messages.some((message) => message.tool?.label === '演练')).toBe(
        true,
      ),
    );
    expect(executeToolCall).not.toHaveBeenCalled();
    expect(useDryRunStore.getState().markers['dev-1']).toMatchObject({ x: 0.5, y: 0.25 });
  });
});
