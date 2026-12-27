import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useExtensionWorkbench } from '@/features/extensions/extension-workbench.store';
import { HomeEditorPane } from '@/layout/shell/HomeEditorPane';
import { executeToolCall, type ToolCall } from '@/lib/ai/agent-tools';
import { aiChat } from '@/lib/rpc';
import { createExtension, listExtensions, loadExtensionView, runExtensionAction, type ExtensionViewPayload } from '@/lib/rpc/extensions';
import { useAiAgentStore } from '@/stores/aiAgent.store';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useDeviceStore } from '@/stores/device.store';
import { useDryRunStore } from '@/stores/dryRun.store';
import { useChatStore } from '@/stores/chat.store';
import { useConfirmStore } from '@/stores/confirm.store';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';
import { MessageView } from '../messages/AiChatMessage';

vi.mock('@/layout/graph-pane/GraphPane', () => ({ GraphPane: () => null }));
vi.mock('@/layout/ai/AiDocumentPane', () => ({ AiDocumentPane: () => null }));
vi.mock(import('@/lib/ai/agent-tools'), async (original) => {
  const actual = await original();
  return {
    ...actual,
    buildAgentContext: vi.fn(() => Promise.resolve('测试工作区')),
    executeToolCall: vi.fn(actual.executeToolCall),
  };
});
vi.mock(import('@/lib/rpc'), async (original) => ({
  ...(await original()),
  aiChat: vi.fn(() => Promise.resolve({ requestId: 'test' })),
  aiChatCancel: vi.fn(() => Promise.resolve({ cancelled: true })),
  onEngineNotification: vi.fn(() => Promise.resolve(() => undefined)),
}));
vi.mock(import('@/lib/rpc/extensions'), async (original) => ({
  ...(await original()),
  createExtension: vi.fn(),
  listExtensions: vi.fn(),
  runExtensionAction: vi.fn(),
  loadExtensionView: vi.fn((): Promise<ExtensionViewPayload> => Promise.resolve({
    extension: { id: 'personal.counter', name: '计数器', version: '1.0.0' },
    view: { id: 'main', title: '计数器' },
    ui: { type: 'text', text: '面板内容' },
    state: null,
  })),
}));

const spec = {
  id: 'personal.counter',
  name: '计数器',
  view: { title: '计数器', render: 'return {"ui": {"type": "text", "text": "original"}}' },
};
const view = { id: 'main', title: '计数器' };
const runtime = {
  id: spec.id,
  name: spec.name,
  version: '1.0.0',
  installed: true,
  enabled: true,
  commands: [],
  views: [view],
};
const tool = (name: string, args: object, id = name): ToolCall => ({
  id, type: 'function', function: { name, arguments: JSON.stringify(args) },
});
const clarify = tool('ask_plugin_user', { mode: 'clarify', prompt: '要监视哪个阶段？', options: ['下载', '解压'] });
const plan = tool('ask_plugin_user', {
  mode: 'plan',
  prompt: '**下载计数**\n\n- 查看安卓下载次数\n- 点击刷新更新统计',
  options: ['按这个方案做', '改成 Windows'],
}, 'plan');
const install = tool('create_plugin', spec);

function Cards() {
  const messages = useChatStore((state) => state.messages);
  return messages.filter((message) => message.role === 'tool').map((message) =>
    <MessageView key={message.id} message={message} />);
}

function counter(count: number): ExtensionViewPayload {
  return {
    extension: runtime, view, state: { count, private: 'only-panel-state' },
    ui: { type: 'stack', children: [
      { type: 'text', text: `计数：${count}` },
      { type: 'button', label: '加一', action: 'increment', values: { by: 1 } },
    ] },
  };
}

async function respond(toolCalls: ToolCall[]): Promise<void> {
  const requestId = await waitFor(() => {
    const id = useChatStore.getState().activeRequestId;
    if (!id) throw new Error('等待模型请求');
    return id;
  });
  act(() => useChatStore.getState().handleEvent({ requestId, kind: 'done', toolCalls }));
}

const start = (text = '做一个计数器', pluginMode = true): void => {
  render(<><Cards /><HomeEditorPane /></>);
  act(() => { useChatStore.getState().submitTask({ text, pluginMode }); });
};

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  useChatStore.getState().clear();
  useChatStore.setState({ permission: 'full', history: [] });
  useAiAgentStore.setState({ maxToolTurns: 8 });
  useDryRunStore.setState({ enabled: false });
  useDeviceStore.setState({ activeId: 'android:a', devices: [] });
  useExtensionWorkbench.setState({ panels: [], activeKey: null });
  useWorkspaceModeStore.getState().close();
  useAiModelsStore.setState({ models: [{
    id: 'test', label: 'Test', baseUrl: 'https://test.invalid/v1', apiKey: 'fake', model: 'test',
  }], activeId: 'test' });
  vi.mocked(createExtension).mockResolvedValue(runtime);
  vi.mocked(listExtensions).mockResolvedValue({ root: '', extensions: [{
    ...runtime, manifestVersion: 2, apiVersion: 1, engines: { gamepilot: '>=0.2.0' }, platforms: ['windows-x64'],
    runtime: { type: 'python', status: 'inactive' },
  }] });
});

afterEach(async () => {
  cleanup();
  useChatStore.getState().cancel();
  await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
});

describe('插件模式中的交互卡', () => {
  it('暂停等回复，用户确认方案后能修改代码、安装、打开并看到真实的加载结果', async () => {
    start();
    await respond([tool('tap_screen', { x: 0.5, y: 0.5 }), clarify]);
    const question = await screen.findByRole('region', { name: '需要你的回复' });
    expect(aiChat).toHaveBeenCalledTimes(1);
    expect(executeToolCall).not.toHaveBeenCalled();
    expect(within(question).getByRole('button', { name: '下载' })).toBeInTheDocument();
    fireEvent.change(within(question).getByRole('textbox'), { target: { value: '下载和解压都监视' } });
    fireEvent.click(within(question).getByRole('button', { name: '发送需求回复' }));
    await waitFor(() => expect(aiChat).toHaveBeenCalledTimes(2));
    expect(vi.mocked(aiChat).mock.calls[1]?.[0].messages).toEqual(expect.arrayContaining([
      { role: 'tool', tool_call_id: clarify.id, content: '{"approved":false,"reply":"下载和解压都监视"}' },
    ]));
    expect(screen.queryByRole('textbox', { name: '插件需求回复' })).toBeNull();

    await respond([plan]);
    const planCard = await screen.findByRole('region', { name: '确认实现方案' });
    expect(within(planCard).getAllByRole('listitem')).toHaveLength(2);
    expect(within(planCard).queryByRole('button', { name: '按这个方案做' })).toBeNull();
    expect(within(planCard).getByRole('button', { name: '改成 Windows' })).toBeVisible();
    fireEvent.click(within(planCard).getByRole('button', { name: '按此实现' }));
    await respond([install]);
    expect(createExtension).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByText('查看或编辑实现'));
    const code = 'return {"ui": {"type": "text", "text": "自己修改"}}';
    fireEvent.change(screen.getByRole('textbox', { name: '面板渲染 · Python' }), { target: { value: code } });
    fireEvent.click(screen.getByRole('button', { name: '确认安装' }));
    await waitFor(() => expect(createExtension).toHaveBeenCalledWith({
      ...spec, commands: [], view: { ...spec.view, render: code },
    }));
    const testButton = await screen.findByRole('button', { name: '打开插件测试' });
    fireEvent.click(testButton);
    await waitFor(() => expect(useExtensionWorkbench.getState().activeKey).toBe(`${spec.id}/main`));
    await respond([tool('run_plugin', { extension: spec.id, view: view.id })]);
    expect(await screen.findByRole('region', { name: '面板加载通过' })).toBeInTheDocument();
  });

  it('按钮失败后回传诊断，复用原方案修复同一插件，重新审核安装后可复测', async () => {
    vi.mocked(loadExtensionView).mockResolvedValueOnce(counter(0)).mockResolvedValueOnce(counter(0));
    vi.mocked(runExtensionAction)
      .mockRejectedValueOnce(new Error('引擎响应超时（>15s）：extension.action 没回。细节见 C:/logs/GamePilot.log'))
      .mockResolvedValueOnce(counter(1));
    start();
    await respond([plan]);
    fireEvent.click(await screen.findByRole('button', { name: '按此实现' }));
    await respond([install]);
    fireEvent.click(await screen.findByRole('button', { name: '确认安装' }));
    const test = tool('test_plugin', { button: '加一', expectText: '计数：1' });
    await respond([test]);
    await waitFor(() => expect(aiChat).toHaveBeenCalledTimes(4));
    expect(useConfirmStore.getState().prompt).toBeNull();
    const error = vi.mocked(aiChat).mock.lastCall?.[0].messages.at(-1)?.content;
    expect(error).toContain('extension.action');
    expect(error).not.toContain('GamePilot.log');

    await respond([tool('ask_plugin_user', { mode: 'plan', prompt: '继续修复？' }, 'duplicate')]);
    await waitFor(() => expect(aiChat).toHaveBeenCalledTimes(5));
    expect(screen.getAllByRole('region', { name: '确认实现方案' })).toHaveLength(1);
    expect(screen.queryByText('继续修复？')).toBeNull();
    await respond([tool('create_plugin', { ...spec, version: '1.0.1' }, 'fix')]);
    const update = await screen.findByRole('button', { name: '确认安装' });
    expect(createExtension).toHaveBeenCalledOnce();
    fireEvent.click(update);
    await waitFor(() => expect(createExtension).toHaveBeenCalledTimes(2));
    await respond([{ ...test, id: 'retest' }]);
    expect(await screen.findByText(/加一：符合预期/)).toBeVisible();
    expect(useConfirmStore.getState().prompt).toBeNull();
    expect(runExtensionAction).toHaveBeenCalledTimes(2);
  });

  it('安装后不再要求确认原方案，但不能拿它安装另一个插件或换平台安装', async () => {
    start();
    await respond([plan]);
    fireEvent.click(await screen.findByRole('button', { name: '按此实现' }));
    await respond([install]);
    fireEvent.click(await screen.findByRole('button', { name: '确认安装' }));
    await respond([tool('create_plugin', { ...spec, id: 'other' }, 'other')]);
    expect(await screen.findByText(/当前方案仅适用于 personal.counter/)).toBeVisible();
    await respond([tool('create_plugin', spec, 'repair')]);
    await screen.findByRole('button', { name: '确认安装' });
    act(() => useDeviceStore.setState({ activeId: 'android:b' }));
    fireEvent.click(screen.getByRole('button', { name: '确认安装' }));
    expect(await screen.findByText(/平台或权限已变化/)).toBeVisible();
    expect(createExtension).toHaveBeenCalledOnce();
  });

  it('直接调用安装或关闭任务不会绕过需求确认', async () => {
    start();
    await respond([install]);
    expect(await screen.findByText(/请先用需求卡确认/)).toBeInTheDocument();
    expect(createExtension).not.toHaveBeenCalled();
    await respond([plan]);
    await screen.findByRole('button', { name: '按此实现' });
    act(() => useChatStore.getState().cancel());
    await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
    expect(screen.queryByRole('button', { name: '按此实现' })).toBeNull();
    expect(createExtension).not.toHaveBeenCalled();
  });

  it('取消安装不再执行同批操作，也不会持久化源码', async () => {
    start();
    await respond([plan]);
    fireEvent.click(await screen.findByRole('button', { name: '按此实现' }));
    await respond([install, tool('tap_screen', { x: 0.5, y: 0.5 })]);
    fireEvent.click(await screen.findByRole('button', { name: '取消安装' }));
    expect(await screen.findByText('用户取消安装')).toBeInTheDocument();
    expect(executeToolCall).not.toHaveBeenCalled();
    act(() => useChatStore.getState().newChat());
    expect(window.localStorage.getItem('gamepilot.ai-history.v1')).not.toContain('original');
  });

  it('用户切换平台后不会把当前任务里的控制动作发到新设备', async () => {
    start();
    await respond([clarify]);
    const option = await screen.findByRole('button', { name: '下载' });
    act(() => useDeviceStore.setState({ activeId: 'android:b' }));
    fireEvent.click(option);
    await respond([tool('tap_screen', { x: 0.25, y: 0.25 })]);
    await waitFor(() => expect(useChatStore.getState().messages.some((m) => m.error?.includes('当前平台已切换'))).toBe(true));
    expect(executeToolCall).not.toHaveBeenCalled();
  });

  it('演练不会显示安装确认，也不会执行插件', async () => {
    useDryRunStore.setState({ enabled: true });
    start();
    await respond([install]);
    expect(await screen.findByText(/创建并安装插件.+未安装/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '确认安装' })).toBeNull();
    expect(createExtension).not.toHaveBeenCalled();
  });

  it('AI 打开真实面板，不执行按钮；测试沿用手动操作后的状态并更新界面', async () => {
    vi.mocked(loadExtensionView).mockResolvedValueOnce(counter(0));
    vi.mocked(runExtensionAction).mockResolvedValueOnce(counter(1)).mockResolvedValueOnce(counter(2));
    start('打开计数器，再测加一');
    await respond([tool('open_plugin', { extension: spec.name })]);
    expect(await screen.findByRole('region', { name: '插件已打开' })).toBeInTheDocument();
    expect(screen.getByText('计数：0')).toBeVisible();
    expect(runExtensionAction).not.toHaveBeenCalled();
    expect(useConfirmStore.getState().prompt).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '加一' }));
    expect(await screen.findByText('计数：1')).toBeVisible();
    await respond([tool('test_plugin', { button: '加一', expectText: '计数：2', values: { by: 100 } })]);
    const result = await screen.findByRole('region', { name: '插件测试结果' });
    expect(useConfirmStore.getState().prompt).toBeNull();
    expect(runExtensionAction).toHaveBeenCalledTimes(2);
    expect(within(result).getByText(/加一：符合预期/)).toBeVisible();
    expect(screen.getByText('计数：2')).toBeVisible();
    expect(loadExtensionView).toHaveBeenCalledOnce();
    expect(runExtensionAction).toHaveBeenLastCalledWith(spec.id, view.id, 'increment', { by: 1 }, { count: 1, private: 'only-panel-state' });
    await waitFor(() => expect(aiChat).toHaveBeenCalledTimes(3));
    const messages = vi.mocked(aiChat).mock.lastCall?.[0].messages;
    const report = messages?.find((message) => message.role === 'tool' && message.tool_call_id === 'test_plugin');
    expect(report?.content).toContain('"passed":true');
    expect(JSON.stringify(messages)).not.toContain('only-panel-state');
  });

  it('普通模式不暴露也不执行打开和测试插件工具', async () => {
    start('打开计数器', false);
    await respond([tool('open_plugin', {}), tool('test_plugin', { button: '加一' })]);
    await waitFor(() => expect(useChatStore.getState().messages.filter((m) => m.error?.includes('请先开启插件模式'))).toHaveLength(2));
    const tools = JSON.stringify(vi.mocked(aiChat).mock.calls[0]?.[0].tools);
    expect(tools).not.toContain('"open_plugin"');
    expect(tools).not.toContain('"test_plugin"');
    expect(listExtensions).not.toHaveBeenCalled();
  });

  it('测试演练不打开面板，也不等待动作确认', async () => {
    useDryRunStore.setState({ enabled: true });
    start('演练打开和测试');
    await respond([tool('open_plugin', {}), tool('test_plugin', { button: '加一' })]);
    expect(await screen.findByText(/测试插件按钮.+未执行/)).toBeInTheDocument();
    expect(useConfirmStore.getState().prompt).toBeNull();
    expect(listExtensions).not.toHaveBeenCalled();
    expect(runExtensionAction).not.toHaveBeenCalled();
    expect(useExtensionWorkbench.getState().panels).toHaveLength(0);
  });

  it('完全权限下连续测试三次，沿用最新状态且全程不弹确认框', async () => {
    vi.mocked(loadExtensionView).mockResolvedValueOnce(counter(0));
    const counts = [1, 2, 3];
    for (const count of counts) vi.mocked(runExtensionAction).mockResolvedValueOnce(counter(count));
    const prompts = vi.fn();
    const unsubscribe = useConfirmStore.subscribe(prompts);
    try {
      start('连续测试三次加一');
      await respond(counts.map((count) => tool('test_plugin', {
        button: '加一', expectText: `计数：${count}`,
      }, `test-${count}`)));
      expect(await screen.findByText('计数：3')).toBeVisible();
      expect(runExtensionAction).toHaveBeenCalledTimes(3);
      for (const count of counts) {
        expect(runExtensionAction).toHaveBeenNthCalledWith(count, spec.id, view.id, 'increment',
          { by: 1 }, { count: count - 1, private: 'only-panel-state' });
      }
      expect(prompts).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it('面板加载中取消任务，即使稍后加载成功也不会发出动作', async () => {
    let finish!: (payload: ExtensionViewPayload) => void;
    vi.mocked(loadExtensionView).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    start('测试计数器加一');
    await respond([tool('test_plugin', { button: '加一' })]);
    await waitFor(() => expect(loadExtensionView).toHaveBeenCalledOnce());
    act(() => useChatStore.getState().cancel());
    act(() => finish(counter(0)));
    expect(await screen.findByText('计数：0')).toBeVisible();
    await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
    expect(useConfirmStore.getState().prompt).toBeNull();
    expect(runExtensionAction).not.toHaveBeenCalled();
  });

  it('断言不满足时报告结果不符合预期，不把执行完成当成测试通过', async () => {
    vi.mocked(loadExtensionView).mockResolvedValueOnce(counter(0));
    vi.mocked(runExtensionAction).mockResolvedValueOnce(counter(1));
    start('测试加一，预期得到 2');
    await respond([tool('test_plugin', { button: '加一', expectText: '计数：2' })]);
    const result = await screen.findByRole('region', { name: '插件测试结果' });
    expect(within(result).getByText(/加一：不符合预期/)).toBeVisible();
    expect(screen.getByText('计数：1')).toBeVisible();
  });

  it('同名按钮不会触发确认或执行', async () => {
    vi.mocked(loadExtensionView).mockResolvedValueOnce({
      extension: runtime, view, state: null,
      ui: { type: 'row', children: [
        { type: 'button', label: '执行', action: 'a' },
        { type: 'button', label: '执行', action: 'b', disabled: true },
      ] },
    });
    start('测试计数器');
    await respond([tool('test_plugin', { button: '执行' })]);
    expect(await screen.findByText(/多个同名按钮，未执行/)).toBeInTheDocument();
    expect(useConfirmStore.getState().prompt).toBeNull();
    expect(runExtensionAction).not.toHaveBeenCalled();
  });
});
