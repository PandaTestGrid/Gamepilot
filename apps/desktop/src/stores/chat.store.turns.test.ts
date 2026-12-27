/** 工具调用轮数：0 = 不限，会话照常跑多轮。 */
import { act, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildAgentContext } from '@/lib/ai/agent-tools';
import { grantEgressConsent } from '@/lib/ai/egress-consent';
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
  reasoningEffort: 'auto' as const,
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
  useAiModelsStore.setState({ models: [MODEL], activeId: MODEL.id });
  vi.mocked(buildAgentContext).mockResolvedValue('system');
});

afterEach(async () => {
  useChatStore.getState().cancel();
  await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
});

describe('工具调用轮数不限', () => {
  it('设为 0 时仍正常发起会话并接收回复', async () => {
    useAiAgentStore.setState({ maxToolTurns: 0 });
    useChatStore.getState().send('你好');

    const requestId = await waitFor(() => {
      const id = useChatStore.getState().activeRequestId;
      expect(id).toBeTruthy();
      return id as string;
    });
    expect(aiChat).toHaveBeenCalledTimes(1);

    act(() =>
      useChatStore.getState().handleEvent({
        requestId,
        kind: 'done',
        content: '收到',
        finishReason: 'stop',
      }),
    );

    await waitFor(() => expect(useChatStore.getState().messages.at(-1)?.text).toBe('收到'));
  });

  it('用户附带的截图以 image_url 发给模型，历史持久化不保存图片数据', async () => {
    const image = 'data:image/jpeg;base64,SHOT';
    grantEgressConsent(MODEL.baseUrl, 'screen');
    useChatStore.getState().submitTask({ text: '看这张截图', images: [image] });

    const requestId = await waitFor(() => {
      const id = useChatStore.getState().activeRequestId;
      expect(id).toBeTruthy();
      return id as string;
    });
    const params = vi.mocked(aiChat).mock.calls.at(-1)![0];
    const sent = params.messages.find((message) => message.role === 'user' && Array.isArray(message.content));
    expect(sent?.content).toEqual([
      { type: 'text', text: '看这张截图' },
      { type: 'image_url', image_url: { url: image } },
    ]);
    expect(useChatStore.getState().messages[0]).toMatchObject({
      role: 'user',
      text: '看这张截图',
      images: [image],
    });

    act(() =>
      useChatStore.getState().handleEvent({
        requestId,
        kind: 'done',
        content: '收到',
        finishReason: 'stop',
      }),
    );
    await waitFor(() => expect(useChatStore.getState().busy).toBe(false));

    useChatStore.getState().newChat();
    const saved = JSON.parse(
      window.localStorage.getItem('gamepilot.ai-history.v1') ?? '[]',
    ) as Array<{ messages: Array<Record<string, unknown>> }>;
    expect(saved[0]?.messages[0]).not.toHaveProperty('images');
  });
});
