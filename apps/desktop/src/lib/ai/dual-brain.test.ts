import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  endDualBrainSession,
  noteDualBrainAssistantText,
  noteDualBrainCaption,
  noteDualBrainTurnCompleted,
  startDualBrainSession,
  suspendDualBrainGoal,
  noteDualBrainToolCall,
} from '@/lib/ai/dual-brain';
import { useDualBrainStore } from '@/stores/dualBrain.store';

const mocks = vi.hoisted(() => ({
  chatOnce: vi.fn(),
  capture: vi.fn(),
  pushFrame: vi.fn(),
  notice: vi.fn(),
  devLog: vi.fn(),
}));

vi.mock('@/lib/ai/ai-chat-once', () => ({ chatOnce: mocks.chatOnce }));
vi.mock('@/lib/device/annotated-frame', () => ({ annotatedFrameDataUrl: mocks.capture }));
vi.mock('@/lib/rpc', () => ({
  devLog: mocks.devLog,
  liveVideoPushFrame: mocks.pushFrame,
  liveVideoBrainNotice: mocks.notice,
}));
vi.mock('@/lib/ai/egress-consent', () => ({ ensureEgressConsent: vi.fn(() => Promise.resolve(true)) }));
vi.mock('@/stores/chat.store', () => ({
  useChatStore: { getState: () => ({ permission: 'full', tasks: { active: null } }) },
}));
vi.mock('@/stores/device.store', () => ({
  useDeviceStore: { getState: () => ({ activeId: 'device-1' }) },
}));
vi.mock('@/stores/aiModels.store', () => ({
  useAiModelsStore: {
    getState: () => ({
      active: () => ({
        id: 'vision',
        label: 'DeepSeek V4',
        baseUrl: 'https://gateway.example',
        apiKey: 'key',
        model: 'deepseek/deepseek-v4-flash',
      }),
    }),
  },
}));

async function settle(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.chatOnce.mockResolvedValue({
    content: '{"decision":"plan","task_completed":false,"next_step":"先点击设置","reason":"还在桌面"}',
  });
  mocks.capture.mockResolvedValue('data:image/jpeg;base64,FRAME');
  mocks.pushFrame.mockResolvedValue({ pushed: false });
  mocks.notice.mockResolvedValue({ ok: true });
  useDualBrainStore.getState().setEnabled(true);
  startDualBrainSession('live-1', () => 'listening');
});

afterEach(() => {
  endDualBrainSession('live-1');
  useDualBrainStore.getState().setEnabled(false);
  vi.useRealTimers();
});

describe('实时双脑控制器', () => {
  it('截图准备期间暂停，不再发起慢脑或注入迟到建议', async () => {
    let resolve!: (text: string) => void;
    mocks.capture.mockReturnValueOnce(new Promise<string>((yes) => { resolve = yes; }));
    noteDualBrainCaption({ text: '打开设置', final: true });
    await settle(200);
    suspendDualBrainGoal();
    resolve('data:image/jpeg;base64,OLD');
    await settle(100);
    expect(mocks.chatOnce).not.toHaveBeenCalled();
    expect(mocks.notice).not.toHaveBeenCalled();
  });

  it('快脑开始新动作使动作前的慢脑完成判断失效', async () => {
    let resolve!: (result: { content: string }) => void;
    mocks.chatOnce.mockReturnValueOnce(new Promise<{ content: string }>((yes) => { resolve = yes; }));
    const onVerified = vi.fn(() => Promise.resolve());
    startDualBrainSession('live-1', () => 'listening', onVerified);
    noteDualBrainCaption({ text: '打开设置', final: true });
    await settle(200);
    noteDualBrainToolCall('tap_screen', '{"x":0.2,"y":0.3}');
    resolve({ content: '{"decision":"complete","task_completed":true,"next_step":"","reason":"旧图"}' });
    await settle(100);
    expect(onVerified).not.toHaveBeenCalled();
    expect(mocks.notice).not.toHaveBeenCalled();
    expect(useDualBrainStore.getState().decision).not.toBe('complete');
  });

  it('把用户最终转写作为目标，异步让慢脑规划并注入内部提示', async () => {
    noteDualBrainCaption({ text: '打开设置把蓝牙关掉', final: true });
    await settle(250);

    expect(mocks.chatOnce).toHaveBeenCalledTimes(1);
    const request = mocks.chatOnce.mock.calls[0]?.[0] as { messages: unknown[]; reasoningEffort?: string };
    expect(request.reasoningEffort).toBe('low');
    expect(JSON.stringify(request.messages)).toContain('打开设置把蓝牙关掉');
    expect(mocks.pushFrame).toHaveBeenCalledWith('live-1', 'FRAME');
    expect(mocks.notice).toHaveBeenCalledWith(
      'live-1',
      expect.stringContaining('慢脑预规划：先点击设置'),
      expect.any(String),
    );
    expect(useDualBrainStore.getState()).toMatchObject({ status: 'ready', decision: 'plan' });
  });

  it('快脑回答结束后复核，并把快脑回复纳入共享时间线', async () => {
    mocks.chatOnce.mockResolvedValue({
      content: '{"decision":"verify","task_completed":false,"next_step":"现在点击蓝牙开关","reason":"设置页已打开"}',
    });
    noteDualBrainCaption({ text: '把蓝牙关掉', final: true });
    noteDualBrainAssistantText('我先打开设置。');
    noteDualBrainTurnCompleted();
    await settle(400);

    expect(mocks.chatOnce).toHaveBeenCalledTimes(1);
    const request = mocks.chatOnce.mock.calls[0]?.[0] as { messages: unknown[] };
    const serialized = JSON.stringify(request.messages);
    expect(serialized).toContain('触发类型：动作后复核/下一步规划');
    expect(serialized).toContain('我先打开设置。');
    expect(mocks.notice).toHaveBeenCalledWith(
      'live-1',
      expect.stringContaining('慢脑复核：现在点击蓝牙开关'),
      expect.any(String),
    );
  });

  it('慢脑判断已完成时不注入提示', async () => {
    mocks.chatOnce.mockResolvedValue({
      content: '{"decision":"complete","task_completed":true,"next_step":"","reason":"已经回到桌面"}',
    });
    noteDualBrainCaption({ text: '回到桌面', final: true });
    noteDualBrainTurnCompleted();
    await settle(400);

    expect(mocks.chatOnce).toHaveBeenCalledTimes(1);
    expect(mocks.notice).not.toHaveBeenCalled();
    expect(useDualBrainStore.getState()).toMatchObject({ status: 'ready', decision: 'complete', summary: '已完成' });
  });

  it('慢脑解析失败时只记录状态，不向快脑注入内容', async () => {
    mocks.chatOnce.mockResolvedValue({ content: '不是 JSON' });
    noteDualBrainCaption({ text: '打开设置', final: true });
    await settle(250);

    expect(mocks.notice).not.toHaveBeenCalled();
    expect(useDualBrainStore.getState().status).toBe('error');
    expect(useDualBrainStore.getState().error).toContain('慢脑输出解析失败');
  });
});
