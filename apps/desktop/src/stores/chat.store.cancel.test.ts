/** 每次会话运行的取消信号、输入锁与异步清理边界。 */
import { waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildAgentContext,
  executeToolCall,
  toolControlsDevice,
  toolNeedsInputLock,
  type ToolOutcome,
} from '@/lib/ai/agent-tools';
import { acquireDeviceInput, releaseDeviceInput } from '@/lib/ai/input-guard';
import { aiChat, aiChatCancel } from '@/lib/rpc';
import { useAiAgentStore } from '@/stores/aiAgent.store';
import { useAgentAuditStore } from '@/stores/agentAudit.store';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';
import { useDeviceStore } from '@/stores/device.store';

vi.mock('@/lib/ai/agent-tools', () => ({
  AGENT_TOOLS: [],
  agentToolsForDevice: vi.fn(() => []),
  buildAgentContext: vi.fn(),
  executeToolCall: vi.fn(),
  toolControlsDevice: vi.fn(),
  toolNeedsInputLock: vi.fn(),
  hasActiveHold: vi.fn(() => false),
  releaseActiveHold: vi.fn(() => Promise.resolve(null)),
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

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const outcome = { content: 'ok', label: '完成' };
const call = { id: 'tool-1', type: 'function' as const, function: { name: 'hold_key', arguments: '{}' } };

async function startTool(): Promise<void> {
  useChatStore.getState().send('按住按键');
  const requestId = await waitFor(() => {
    const id = useChatStore.getState().activeRequestId;
    expect(id).not.toBeNull();
    return id!;
  });
  useChatStore.getState().handleEvent({ requestId, kind: 'done', toolCalls: [call] });
}

function abortableTool() {
  const released = vi.fn();
  let toolSignal: AbortSignal | undefined;
  vi.mocked(executeToolCall).mockImplementation(async (_call, _permission, signal) => {
    toolSignal = signal;
    try {
      await new Promise<void>((_resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error('aborted'));
          return;
        }
        signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
      return outcome;
    } finally {
      released();
    }
  });
  return { released, signal: () => toolSignal };
}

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
  const model = { id: 'm1', label: 'Test', baseUrl: 'https://example.test', apiKey: '', model: 'test' };
  useAiModelsStore.setState({ models: [model], activeId: model.id });
  useDeviceStore.setState({ activeId: 'device-1' });
  useAiAgentStore.setState({ maxToolTurns: 8 });
  vi.mocked(buildAgentContext).mockResolvedValue('system');
  vi.mocked(toolControlsDevice).mockReturnValue(true);
  vi.mocked(toolNeedsInputLock).mockReturnValue(true);
  vi.mocked(acquireDeviceInput).mockResolvedValue();
  vi.mocked(executeToolCall).mockResolvedValue(outcome);
});

afterEach(async () => {
  useChatStore.getState().cancel();
  await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
  useChatStore.getState().clear();
});

describe('会话工具取消', () => {
  it('引导不打断已经开始的工具，下一轮保留其结果并跳过尚未开始的旧动作', async () => {
    const trigger = deferred<ToolOutcome>();
    vi.mocked(executeToolCall).mockReturnValue(trigger.promise);
    useChatStore.getState().send('查看设置');
    await waitFor(() => expect(aiChat).toHaveBeenCalledOnce());
    const requestId = useChatStore.getState().activeRequestId!;
    const oldCalls = [call, { ...call, id: 'stale-tool' }];
    useChatStore.getState().handleEvent({ requestId, kind: 'done', toolCalls: oldCalls });
    await waitFor(() => expect(executeToolCall).toHaveBeenCalledOnce());
    const taskId = useChatStore.getState().tasks.active!.id;
    expect(useChatStore.getState().submitTask({ text: '不要修改设置', targetId: taskId }, 'steer')).toMatchObject({
      status: 'steering', taskId,
    });
    expect(vi.mocked(executeToolCall).mock.calls[0]?.[2]?.aborted).toBe(false);
    expect(aiChatCancel).not.toHaveBeenCalled();
    trigger.resolve(outcome);
    await waitFor(() => expect(aiChat).toHaveBeenCalledTimes(2));
    const second = vi.mocked(aiChat).mock.calls[1]![0];
    expect(second.messages.slice(-4)).toEqual([
      { role: 'assistant', content: undefined, tool_calls: oldCalls },
      { role: 'tool', tool_call_id: call.id, content: 'ok' },
      { role: 'tool', tool_call_id: 'stale-tool', content: '未执行：用户更新了任务要求' },
      { role: 'user', content: '不要修改设置' },
    ]);
    expect(executeToolCall).toHaveBeenCalledOnce();
    expect(useChatStore.getState().tasks.active?.id).toBe(taskId);
  });

  it('打断并执行会等设备输入释放才开始下一任务', async () => {
    const running = abortableTool();
    const release = deferred<void>();
    vi.mocked(releaseDeviceInput).mockReturnValueOnce(release.promise);
    await startTool();
    await waitFor(() => expect(executeToolCall).toHaveBeenCalledOnce());
    const task = useChatStore.getState().tasks.active!;
    const next = useChatStore.getState().submitTask({ text: '改查音量', targetId: task.id }, 'replace');
    expect(next.status).toBe('replacing');
    expect(running.signal()?.aborted).toBe(true);
    await waitFor(() => expect(releaseDeviceInput).toHaveBeenCalledOnce());
    expect(aiChat).toHaveBeenCalledOnce();
    release.resolve();
    await waitFor(() => expect(aiChat).toHaveBeenCalledTimes(2));
    expect(useChatStore.getState().tasks.active?.text).toBe('改查音量');
  });

  it('跨工具的按下、移动和抬起共用一次输入授权，只在抬起后释放', async () => {
    const calls = ['down', 'move', 'up'].map((phase) => ({
      id: phase,
      type: 'function' as const,
      function: { name: 'touch_screen', arguments: JSON.stringify({ phase, x: 0.3, y: 0.5 }) },
    }));
    vi.mocked(executeToolCall).mockImplementation((item) => {
      expect(releaseDeviceInput).not.toHaveBeenCalled();
      return Promise.resolve({ ...outcome, touchHeld: item.id !== 'up' });
    });
    useChatStore.getState().send('拖动画面');
    const requestId = await waitFor(() => {
      const id = useChatStore.getState().activeRequestId;
      expect(id).not.toBeNull();
      return id!;
    });
    useChatStore.getState().handleEvent({ requestId, kind: 'done', toolCalls: calls });
    await waitFor(() => expect(releaseDeviceInput).toHaveBeenCalledOnce());
    expect(acquireDeviceInput).toHaveBeenCalledOnce();
    expect(executeToolCall).toHaveBeenCalledTimes(3);
    const owner = vi.mocked(acquireDeviceInput).mock.calls[0]?.[1];
    expect(vi.mocked(executeToolCall).mock.calls.map((args) => args[3]?.deviceInputOwner)).toEqual([
      owner, owner, owner,
    ]);
    expect(releaseDeviceInput).toHaveBeenCalledWith('device-1', owner);
  });

  it('取消后释放失败仍记录审计，工具卡不再显示运行中', async () => {
    const record = vi.spyOn(useAgentAuditStore.getState(), 'record');
    vi.mocked(executeToolCall).mockImplementation(async (_call, _permission, signal) => {
      await new Promise<void>((resolve) =>
        signal?.addEventListener('abort', () => resolve(), { once: true }),
      );
      throw new Error('keyboard_control cleanup failed: disconnected');
    });
    await startTool();
    await waitFor(() => expect(executeToolCall).toHaveBeenCalled());
    useChatStore.getState().cancel();
    await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
    expect(
      record.mock.calls.some(([entry]) => entry.ok === false && entry.detail.includes('cleanup failed')),
    ).toBe(true);
    expect(useChatStore.getState().messages.find((m) => m.tool)?.tool?.status).toBe('error');
    record.mockRestore();
  });

  it('等待输入锁时切设备，不得在未检查锁的新设备执行工具', async () => {
    const gate = deferred<void>();
    vi.mocked(acquireDeviceInput).mockReturnValueOnce(gate.promise);
    await startTool();
    await waitFor(() =>
      expect(acquireDeviceInput).toHaveBeenCalledWith('device-1', expect.any(String)),
    );
    useDeviceStore.setState({ activeId: 'device-2' });
    gate.resolve();
    await waitFor(() =>
      expect(releaseDeviceInput).toHaveBeenCalledWith('device-1', expect.any(String)),
    );
    expect(executeToolCall).not.toHaveBeenCalled();
    expect(useChatStore.getState().messages.some((m) => m.error?.includes('当前设备已切换'))).toBe(true);
  });

  it.each(['cancel', 'clear', 'newChat', 'openConversation', 'permission'] as const)(
    '%s 在工具 promise 未完成时立即 abort 并释放工具和输入锁',
    async (stop) => {
      const tool = abortableTool();
      await startTool();
      await waitFor(() => expect(executeToolCall).toHaveBeenCalledOnce());
      expect(tool.signal()?.aborted).toBe(false);
      if (stop === 'permission') {
        useChatStore.getState().setPermission('readonly');
      } else if (stop === 'openConversation') {
        useChatStore.setState({ history: [{ id: 100, title: '旧会话', messages: [], updatedAt: 0 }] });
        useChatStore.getState().openConversation(100);
      } else {
        useChatStore.getState()[stop]();
      }
      expect(tool.signal()?.aborted).toBe(true);
      await waitFor(() => expect(tool.released).toHaveBeenCalledOnce());
      await waitFor(() =>
        expect(releaseDeviceInput).toHaveBeenCalledExactlyOnceWith('device-1', expect.any(String)),
      );
      await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
      expect(aiChat).toHaveBeenCalledOnce();
      expect(useChatStore.getState().messages.every((message) => !message.streaming)).toBe(true);
      if (stop === 'clear' || stop === 'newChat' || stop === 'openConversation') {
        expect(useChatStore.getState().messages).toEqual([]);
      }
      if (stop === 'newChat' || stop === 'openConversation') {
        expect(useChatStore.getState().history[0]?.title).toBe('按住按键');
      }
    },
  );

  it('输入 guard 的 acquire 在取消后完成：不执行工具，仍释放已获得的 guard', async () => {
    const acquisition = deferred<void>();
    vi.mocked(acquireDeviceInput).mockReturnValue(acquisition.promise);
    await startTool();
    await waitFor(() => expect(acquireDeviceInput).toHaveBeenCalledOnce());
    useChatStore.getState().cancel();
    acquisition.resolve();
    await waitFor(() =>
      expect(releaseDeviceInput).toHaveBeenCalledExactlyOnceWith('device-1', expect.any(String)),
    );
    expect(executeToolCall).not.toHaveBeenCalled();
  });

  it('旧工具不响应 abort 而稍后完成时，finally 不覆盖新运行，迟到事件也不污染新消息', async () => {
    const oldTool = deferred<ToolOutcome>();
    vi.mocked(executeToolCall).mockReturnValue(oldTool.promise);
    await startTool();
    await waitFor(() => expect(executeToolCall).toHaveBeenCalledOnce());
    const oldRequestId = vi.mocked(aiChat).mock.calls[0]![0].requestId;
    const oldSignal = vi.mocked(executeToolCall).mock.calls[0]![2];
    useChatStore.getState().newChat();
    useChatStore.getState().send('新运行');
    const newRequestId = await waitFor(() => {
      expect(aiChat).toHaveBeenCalledTimes(2);
      return useChatStore.getState().activeRequestId!;
    });
    oldTool.resolve({ ...outcome, subtask: '旧任务' });
    await waitFor(() => expect(releaseDeviceInput).toHaveBeenCalledOnce());
    expect(oldSignal?.aborted).toBe(true);
    expect(useChatStore.getState().busy).toBe(true);
    expect(useChatStore.getState().activeRequestId).toBe(newRequestId);
    expect(useChatStore.getState().subtask).toBeNull();
    useChatStore.getState().handleEvent({ requestId: oldRequestId, kind: 'delta', content: '迟到' });
    useChatStore.getState().handleEvent({ requestId: oldRequestId, kind: 'done' });
    expect(useChatStore.getState().messages.at(-1)?.text).toBe('');
    expect(useChatStore.getState().messages.at(-1)?.streaming).toBe(true);
    useChatStore.getState().handleEvent({ requestId: newRequestId, kind: 'done', content: '新完成' });
    await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
  });

  it('clear 也取消并唤醒正在等待的模型请求', async () => {
    useChatStore.getState().send('等待回复');
    const requestId = await waitFor(() => {
      expect(useChatStore.getState().activeRequestId).not.toBeNull();
      return useChatStore.getState().activeRequestId!;
    });
    useChatStore.getState().clear();
    expect(aiChatCancel).toHaveBeenCalledExactlyOnceWith(requestId);
    await Promise.resolve();
    expect(useChatStore.getState().messages).toEqual([]);
    expect(useChatStore.getState().busy).toBe(false);
  });

  it('构建上下文失败也收口到错误消息并清理 busy', async () => {
    vi.mocked(buildAgentContext).mockRejectedValue(new Error('context failed'));
    useChatStore.getState().send('构建上下文');
    await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
    expect(useChatStore.getState().messages.at(-1)?.error).toBe('context failed');
    expect(aiChat).not.toHaveBeenCalled();
  });

  it.each(['resolve', 'reject'] as const)('取消上下文构建后 %s 不会发送请求或遗留错误', async (finish) => {
    const context = deferred<string>();
    vi.mocked(buildAgentContext).mockReturnValue(context.promise);
    useChatStore.getState().send('构建上下文');
    useChatStore.getState().cancel();
    if (finish === 'resolve') context.resolve('system');
    else context.reject(new Error('context aborted'));
    await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
    expect(aiChat).not.toHaveBeenCalled();
    expect(useChatStore.getState().messages).toHaveLength(1);
  });

  it('busy 时拒绝第二次 send，设置相同权限不取消当前工具', async () => {
    const tool = abortableTool();
    await startTool();
    await waitFor(() => expect(executeToolCall).toHaveBeenCalledOnce());
    useChatStore.getState().send('不能并发启动');
    useChatStore.getState().setPermission('full');
    expect(tool.signal()?.aborted).toBe(false);
    expect(useChatStore.getState().messages.filter((message) => message.role === 'user')).toHaveLength(1);
    expect(aiChat).toHaveBeenCalledOnce();
  });

  it('正常工具结果仍回给下一轮模型，run finally 也 abort 其 signal', async () => {
    await startTool();
    await waitFor(() => expect(aiChat).toHaveBeenCalledTimes(2));
    const second = vi.mocked(aiChat).mock.calls[1]![0];
    expect(second.messages).toContainEqual({ role: 'tool', tool_call_id: call.id, content: 'ok' });
    const signal = vi.mocked(executeToolCall).mock.calls[0]![2];
    expect(signal?.aborted).toBe(false);
    useChatStore.getState().handleEvent({ requestId: second.requestId, kind: 'done', content: '完成' });
    await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
    expect(signal?.aborted).toBe(true);
    expect(useChatStore.getState().messages.at(-1)?.text).toBe('完成');
  });
});
