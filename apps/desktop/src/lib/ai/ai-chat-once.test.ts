import { describe, expect, it, vi } from 'vitest';

import { chatOnce } from '@/lib/ai/ai-chat-once';

const mocks = vi.hoisted(() => ({
  chat: vi.fn(),
  cancel: vi.fn(() => Promise.resolve({ cancelled: true })),
  handler: null as ((notification: { method: string; params: Record<string, unknown> }) => void) | null,
}));

vi.mock('@/lib/rpc', () => ({
  aiChat: mocks.chat,
  aiChatCancel: mocks.cancel,
  onEngineNotification: (handler: (notification: { method: string; params: Record<string, unknown> }) => void) => {
    mocks.handler = handler;
    return Promise.resolve(() => undefined);
  },
}));

describe('一次性 AI 调用', () => {
  it('收集流式 delta 并用 done 返回完整内容', async () => {
    mocks.chat.mockImplementation(({ requestId }: { requestId: string }) => Promise.resolve({ requestId }));
    const pending = chatOnce({
      baseUrl: 'https://gateway.example',
      apiKey: 'sk-test',
      model: 'deepseek/deepseek-v4-flash',
      messages: [{ role: 'user', content: '你好' }],
    });
    await vi.waitFor(() => expect(mocks.chat).toHaveBeenCalledTimes(1));
    const requestId = (mocks.chat.mock.calls[0]?.[0] as { requestId: string }).requestId;
    mocks.handler?.({ method: 'ai.chat.event', params: { requestId, kind: 'delta', content: '{"decision":' } });
    mocks.handler?.({ method: 'ai.chat.event', params: { requestId, kind: 'delta', content: '"none"}' } });
    mocks.handler?.({ method: 'ai.chat.event', params: { requestId, kind: 'done', content: '' } });

    await expect(pending).resolves.toMatchObject({ content: '{"decision":"none"}' });
  });

  it('取消时向引擎发送 ai.chat.cancel 并结束等待', async () => {
    mocks.chat.mockClear();
    mocks.cancel.mockClear();
    mocks.chat.mockImplementation(({ requestId }: { requestId: string }) => Promise.resolve({ requestId }));
    const controller = new AbortController();
    const pending = chatOnce({
      baseUrl: 'https://gateway.example',
      apiKey: 'sk-test',
      model: 'deepseek/deepseek-v4-flash',
      messages: [{ role: 'user', content: '你好' }],
    }, { signal: controller.signal });
    await vi.waitFor(() => expect(mocks.chat).toHaveBeenCalledTimes(1));
    const requestId = (mocks.chat.mock.calls[0]?.[0] as { requestId: string }).requestId;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.cancel).toHaveBeenCalledWith(requestId);
  });
});
