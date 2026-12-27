import { beforeEach, describe, expect, it, vi } from 'vitest';

import { aiChat } from '@/lib/rpc';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';

vi.mock('@/lib/rpc', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  aiChat: vi.fn(({ requestId }: { requestId: string }) => Promise.resolve({ requestId })),
  aiChatCancel: vi.fn(() => Promise.resolve({ cancelled: true })),
  graphGet: vi.fn(() => Promise.resolve({ flow: null })),
  onEngineNotification: vi.fn(() => Promise.resolve(() => undefined)),
}));

beforeEach(() => {
  useChatStore.getState().clear();
  vi.clearAllMocks();
  const model = { id: 'test', label: 'Test', baseUrl: 'https://example.test', apiKey: '', model: 'test' };
  useAiModelsStore.setState({ models: [model], activeId: model.id });
});

describe('AI Agent 语音委派', () => {
  it('等待 Agent 完成后返回新增的最终回复', async () => {
    const pending = useChatStore.getState().delegateTask('打开系统设置');
    await vi.waitFor(() => expect(aiChat).toHaveBeenCalledOnce());
    const requestId = useChatStore.getState().activeRequestId!;
    useChatStore.getState().handleEvent({ requestId, kind: 'done', content: '已打开系统设置' });
    await expect(pending).resolves.toBe('已打开系统设置');
  });

  it('Agent 被用户打断时返回已取消而非部分回复', async () => {
    const pending = useChatStore.getState().delegateTask('连续点击屏幕');
    await vi.waitFor(() => expect(aiChat).toHaveBeenCalledOnce());
    const requestId = useChatStore.getState().activeRequestId!;
    useChatStore.getState().handleEvent({ requestId, kind: 'delta', content: '部分回复' });
    useChatStore.getState().cancel();
    await expect(pending).resolves.toBe('任务已取消');
    expect(useChatStore.getState().messages.at(-1)?.text).toBe('部分回复');
  });
});
