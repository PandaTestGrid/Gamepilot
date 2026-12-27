import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aiChat, aiChatCancel } from '@/lib/rpc';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';
import { useDeviceStore } from '@/stores/device.store';
import type { AgentTaskMode } from './agent-task-scheduler';
import { executeLiveDirectTool } from './live-direct-tools';
import { LiveTaskRunner, taskCommand } from './live-task-runner';

vi.mock('./live-direct-tools', () => ({
  isLiveDirectTool: (name: string) => name === 'tap_screen',
  executeLiveDirectTool: vi.fn(),
}));
vi.mock('@/lib/rpc', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  aiChat: vi.fn(),
  aiChatCancel: vi.fn(() => Promise.resolve({ cancelled: true })),
  graphGet: vi.fn(() => Promise.resolve({ flow: null })),
  onEngineNotification: vi.fn(() => Promise.resolve(() => undefined)),
}));

function deferred<T>() {
  let finish!: (value: T) => void;
  const done = new Promise<T>((resolve) => { finish = resolve; });
  return { done, finish };
}
const report = vi.fn();
let runner: LiveTaskRunner;
const start = async (id: string, message: string, mode?: AgentTaskMode, task_id?: string) =>
  JSON.parse(await runner.run(id, 'delegate_task', JSON.stringify({ message, mode, task_id }), '正在处理')) as
    { status: string; taskId: string };
const tap = () => runner.run('tap', 'tap_screen', '{"x":0.1,"y":0.3}', '点击');
const finishCurrent = (content: string) => {
  const requestId = useChatStore.getState().activeRequestId!;
  expect(requestId).not.toBeNull();
  useChatStore.getState().handleEvent({ requestId, kind: 'done', content });
};

beforeEach(() => {
  vi.clearAllMocks();
  report.mockReset();
  useDeviceStore.setState({ activeId: 'win' });
  useChatStore.getState().clear();
  const model = { id: 'test', label: 'Test', baseUrl: 'https://example.test', apiKey: '', model: 'test' };
  useAiModelsStore.setState({ models: [model], activeId: model.id });
  runner = new LiveTaskRunner(report);
  vi.mocked(aiChat).mockReset().mockImplementation(({ requestId }) => Promise.resolve({ requestId }));
  vi.mocked(executeLiveDirectTool).mockReset().mockResolvedValue({ content: 'sent', feedback: '已发送' });
});
afterEach(() => {
  runner.dispose();
  useChatStore.getState().clear();
});

describe('双工异步任务', () => {
  it('立即应答，插话查进度和重复委派不重启 Agent', async () => {
    const first = await start('1', '导航');
    expect(first.status).toBe('running');
    expect(first.taskId).toBeTypeOf('string');
    await vi.waitFor(() => expect(aiChat).toHaveBeenCalledOnce());
    runner.speechStarted();
    expect(JSON.parse(await runner.control('status'))).toMatchObject({ taskId: first.taskId, status: 'running' });
    expect(await start('3', '导航')).toMatchObject({ taskId: first.taskId });
    expect(aiChat).toHaveBeenCalledOnce();
    expect(aiChatCancel).not.toHaveBeenCalled();
    finishCurrent('完成');
    await vi.waitFor(async () => {
      expect(JSON.parse(await runner.control('status'))).toMatchObject({ status: 'completed', result: '完成' });
    });
  });

  it('连续替换只启动最后一条，设备直控不能绕过交接', async () => {
    const ack = deferred<{ requestId: string }>();
    vi.mocked(aiChat).mockReturnValueOnce(ack.done);
    const first = await start('1', '导航');
    await vi.waitFor(() => expect(aiChat).toHaveBeenCalledOnce());
    const oldId = vi.mocked(aiChat).mock.calls[0]![0].requestId;
    await expect(start('no-id', '改查任务', 'replace')).rejects.toThrow('task_id');
    expect(await start('2', '改查任务', 'replace', first.taskId)).toMatchObject({ status: 'replacing' });
    const latest = await start('3', '打开背包', 'replace', first.taskId);
    expect(latest.status).toBe('replacing');
    expect(aiChatCancel).toHaveBeenCalledExactlyOnceWith(oldId);
    await expect(tap()).rejects.toThrow('已有 Agent 任务');
    expect(executeLiveDirectTool).not.toHaveBeenCalled();
    expect(aiChat).toHaveBeenCalledOnce();
    ack.finish({ requestId: oldId });
    await vi.waitFor(() => expect(aiChat).toHaveBeenCalledTimes(2));
    expect(useChatStore.getState().tasks.active?.id).toBe(latest.taskId);
    expect(useChatStore.getState().messages.some((item) => item.text === '改查任务')).toBe(false);
    await expect(start('stale', '只看', 'steer', first.taskId)).rejects.toThrow('目标任务已变化');
  });

  it('明确替换可取消旧直控，等释放后再接管', async () => {
    const pending = deferred<string>();
    vi.mocked(executeLiveDirectTool).mockImplementationOnce(() => pending.done.then((content) => ({ content, feedback: null })));
    const direct = tap();
    const next = start('new', '打开背包', 'replace');
    expect(vi.mocked(executeLiveDirectTool).mock.calls[0]?.[0].signal.aborted).toBe(true);
    expect(aiChat).not.toHaveBeenCalled();
    pending.finish('late');
    expect(JSON.parse(await direct)).toMatchObject({ status: 'cancelled' });
    expect((await next).status).toBe('running');
    await vi.waitFor(() => expect(aiChat).toHaveBeenCalledOnce());
  });

  it('暂停后不接受旧指令，恢复从新画面重新规划并保留引导', async () => {
    const first = await start('1', '导航');
    await vi.waitFor(() => expect(aiChat).toHaveBeenCalledOnce());
    expect((await start('s', '不要离开当前地图', 'steer', first.taskId)).status).toBe('steering');
    await runner.control('pause');
    await expect(tap()).rejects.toThrow('等待用户新指令');
    await runner.control('resume');
    await vi.waitFor(() => expect(aiChat).toHaveBeenCalledTimes(2));
    expect(vi.mocked(aiChat).mock.calls[1]?.[0].messages.at(-1)?.content).toBe(
      '从当前画面核对进度后继续，不重复已完成步骤：导航\n补充要求：不要离开当前地图',
    );
    expect(executeLiveDirectTool).not.toHaveBeenCalled();
    expect(taskCommand('停一下！')).toBe('pause');
    expect(taskCommand('现在做到哪里了？')).toBe('status');
    expect(taskCommand('停止')).toBe('stop');
    expect(taskCommand('别停止，继续走')).toBeNull();
  });

  it('电话不能取消不属于它的普通聊天', async () => {
    const chat = useChatStore.getState().submitTask({ text: '普通聊天' });
    await vi.waitFor(() => expect(aiChat).toHaveBeenCalledOnce());
    await expect(start('1', '导航')).rejects.toThrow('其他 AI 会话');
    runner.stop();
    expect(aiChatCancel).not.toHaveBeenCalled();
    expect(useChatStore.getState().tasks.active?.id).toBe(chat.status === 'running' ? chat.taskId : null);
  });

  it('旧模型没传 mode 时默认排队，结束通话不执行排队任务', async () => {
    await start('1', '导航');
    await vi.waitFor(() => expect(aiChat).toHaveBeenCalledOnce());
    expect((await start('2', '检查背包')).status).toBe('queued');
    expect(aiChatCancel).not.toHaveBeenCalled();
    runner.dispose();
    await vi.waitFor(() => expect(useChatStore.getState().busy).toBe(false));
    expect(useChatStore.getState().tasks.queue).toEqual([]);
    expect(aiChat).toHaveBeenCalledOnce();
  });
});
