/** 会话请求把当前模型的推理等级传给引擎；默认等级不传。 */
import { act, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildAgentContext, executeToolCall } from '@/lib/ai/agent-tools';
import { aiChat } from '@/lib/rpc';
import { useAiAgentStore } from '@/stores/aiAgent.store';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';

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
}));

const MODEL = {
  id: 'm1',
  label: 'Test',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: 'sk-test',
  model: 'deepseek-v4-flash',
};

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
  useAiAgentStore.setState({ maxToolTurns: 8 });
  vi.mocked(buildAgentContext).mockResolvedValue('system');
});

afterEach(async () => {
  useChatStore.getState().cancel();
  await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
});

describe('会话推理等级', () => {
  it('关闭思考时把 off 传给引擎', async () => {
    useAiModelsStore.setState({
      models: [{ ...MODEL, reasoningEffort: 'off' }],
      activeId: MODEL.id,
    });
    useChatStore.getState().send('你好');

    await waitFor(() => expect(aiChat).toHaveBeenCalled());
    expect(vi.mocked(aiChat).mock.calls[0]?.[0]).toMatchObject({ reasoningEffort: 'off' });
  });

  it('默认等级不传 reasoningEffort', async () => {
    useAiModelsStore.setState({
      models: [{ ...MODEL, reasoningEffort: 'auto' }],
      activeId: MODEL.id,
    });
    useChatStore.getState().send('你好');

    await waitFor(() => expect(aiChat).toHaveBeenCalled());
    expect(vi.mocked(aiChat).mock.calls[0]?.[0]).not.toHaveProperty('reasoningEffort');
  });

  it('运行中把等级改成关闭，下一次模型调用开始生效', async () => {
    vi.mocked(executeToolCall).mockResolvedValue({ content: 'ok', label: '完成' });
    useAiModelsStore.setState({
      models: [{ ...MODEL, reasoningEffort: 'high' }],
      activeId: MODEL.id,
    });
    useChatStore.getState().send('你好');
    const requestId = await waitFor(() => {
      expect(aiChat).toHaveBeenCalledTimes(1);
      const id = useChatStore.getState().activeRequestId;
      expect(id).toBeTruthy();
      return id as string;
    });

    useAiModelsStore.getState().setReasoningEffort(MODEL.id, 'off');
    act(() =>
      useChatStore.getState().handleEvent({
        requestId,
        kind: 'done',
        toolCalls: [
          {
            id: 'call-1',
            type: 'function',
            function: { name: 'read_run_status', arguments: '{}' },
          },
        ],
      }),
    );

    await waitFor(() => expect(aiChat).toHaveBeenCalledTimes(2));
    expect(vi.mocked(aiChat).mock.calls[0]?.[0]).toMatchObject({ reasoningEffort: 'high' });
    expect(vi.mocked(aiChat).mock.calls[1]?.[0]).toMatchObject({ reasoningEffort: 'off' });
  });
});
