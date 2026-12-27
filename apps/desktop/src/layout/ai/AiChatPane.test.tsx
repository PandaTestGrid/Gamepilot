/**
 * 右侧 AI 会话栏：面板头 + 模型切换 + 流式消息（含思考过程）。
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AiChatPane } from '@/layout/ai/AiChatPane';
import { grantEgressConsent } from '@/lib/ai/egress-consent';
import { aiChat, fetchFrameDataUrl, listExtensions, runExtensionCommand } from '@/lib/rpc';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';
import { useDeviceStore } from '@/stores/device.store';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useDryRunStore } from '@/stores/dryRun.store';
import { useHttpAutomationStore } from '@/stores/httpAutomation.store';
import { useUiStore } from '@/stores/ui.store';
import { useVoiceStore } from '@/stores/voice.store';
import { useVoiceModelStore } from '@/stores/voiceModel.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';

vi.mock('@/lib/rpc', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    aiChat: vi.fn(() => Promise.resolve({ requestId: 'test' })),
    aiChatCancel: vi.fn(() => Promise.resolve({ cancelled: true })),
    fetchFrameDataUrl: vi.fn(() => Promise.resolve(null)),
    listExtensions: vi.fn(() => Promise.resolve({ extensions: [], root: '' })),
    runExtensionCommand: vi.fn(() => Promise.resolve({ result: null })),
    onEngineNotification: vi.fn(() => Promise.resolve(() => undefined)),
  };
});
vi.mock('@/components/ui/live-waveform', () => ({
  LiveWaveform: () => <div data-testid="ai-live-waveform" />,
}));

const MODEL = {
  id: 'm1',
  label: 'DeepSeek V3',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: 'sk-test',
  model: 'deepseek-chat',
  reasoningEffort: 'auto' as const,
};

beforeEach(() => {
  useChatStore.getState().clear();
  window.localStorage.clear();
  useChatStore.setState({
    messages: [],
    history: [],
    permission: 'full',
    activeRequestId: null,
    streamingId: null,
    busy: false,
  });
  useAiModelsStore.setState({ models: [], activeId: null });
  useDeviceStore.setState({ activeId: '', devices: [] });
  vi.mocked(fetchFrameDataUrl).mockResolvedValue(null);
  vi.mocked(aiChat).mockClear();
  vi.mocked(listExtensions).mockResolvedValue({ extensions: [], root: '' });
  vi.mocked(runExtensionCommand).mockReset();
  vi.mocked(runExtensionCommand).mockResolvedValue({ result: null });
  useUiStore.setState({ chatOpen: true, settingsOpen: false });
  useDryRunStore.setState({ enabled: false, markers: {} });
  useDualBrainStore.setState({ enabled: false });
  useVoiceModelStore.setState({ protocol: 'realtime' });
  useHttpAutomationStore.setState({ active: false, phase: 'listening', activity: null, feedback: null, liveText: '', listening: false, transcript: [] } as never);
  useVoiceStore.setState({ recording: false, transcribing: false, continuous: false, analyser: null, dictationText: '', lastDictation: '' });
  useLiveVideoStore.setState({
    active: false,
    phase: 'idle',
    sessionId: null,
    analyser: null,
    activity: null,
    feedback: null,
    transcript: [],
    apiKey: '',
  });
});

describe('AI 会话栏', () => {
  it('内容使用黑色画布底，输入区使用深灰面板形成分层', () => {
    render(<AiChatPane />);
    expect(screen.getByTestId('ai-chat-surface')).toHaveClass('bg-canvas');
    expect(screen.getByTestId('ai-chat-composer')).toHaveClass('bg-panel', 'border-t');
    expect(screen.getByTestId('ai-chat-input').parentElement).toHaveClass('bg-canvas', 'rounded-sm', 'border-line');
  });

  it('发送按钮为圆形，空草稿保持灰态，有草稿才高亮', async () => {
    const user = userEvent.setup();
    render(<AiChatPane />);
    const send = screen.getByTestId('ai-chat-send');
    expect(send).toBeDisabled();
    expect(send).toHaveClass('size-6', 'rounded-full', 'border-line', 'bg-raised', 'text-faint');
    expect(send.querySelector('svg')).toHaveClass('lucide-arrow-up');

    await user.type(screen.getByTestId('ai-chat-input'), '你好');
    expect(send).toBeEnabled();
    expect(send).toHaveClass('border-brand', 'bg-brand', 'text-canvas');
    expect(send).not.toHaveClass('bg-raised');
  });
  it('空态显示清晰标题和快捷入口，入口发送完整原始提示词', async () => {
    useAiModelsStore.setState({ models: [MODEL], activeId: MODEL.id });
    const send = vi.spyOn(useChatStore.getState(), 'send').mockImplementation(() => undefined);
    render(<AiChatPane />);
    expect(screen.getByRole('heading', { name: '从一个想法开始' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '理解当前模块' }));
    expect(send).toHaveBeenCalledWith('解释一下当前选中的模块');
    send.mockRestore();
  });

  it('未配置模型的空态提供设置入口', async () => {
    render(<AiChatPane />);
    await userEvent.click(screen.getByRole('button', { name: '添加模型' }));
    expect(useUiStore.getState().settingsOpen).toBe(true);
  });

  it('是一栏带面板头的界面（标题「AI 会话」），不是浮层', () => {
    render(<AiChatPane />);

    expect(screen.getByText('AI 会话')).toBeInTheDocument();
    expect(screen.getByTestId('ai-chat-input')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '历史会话' })).toBeInTheDocument();
    expect(screen.getByTestId('ai-permission')).toBeInTheDocument();
  });

  it('可在「会话 / 操作模型」之间切换，运行控制与实时键位不放在设置弹框', async () => {
    render(<AiChatPane />);

    await userEvent.click(screen.getByRole('button', { name: '操作模型' }));
    expect(screen.getByTestId('action-model-start')).toBeInTheDocument();
    expect(screen.queryByTestId('ai-chat-input')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: '会话' }));
    expect(screen.getByTestId('ai-chat-input')).toBeInTheDocument();
    expect(screen.queryByTestId('action-model-start')).toBeNull();
  });

  it('「小猫」页签展示可互动小猫和变声复读入口', async () => {
    render(<AiChatPane />);
    await userEvent.click(screen.getByRole('button', { name: '小猫' }));
    expect(screen.getAllByText('小猫').length).toBeGreaterThan(0);
    expect(screen.getByTestId('ai-cat-pane')).toBeInTheDocument();
    expect(screen.getByTestId('ai-live-avatar')).toHaveAttribute('data-variant', 'stage');
    expect(screen.getByTestId('cat-voice-repeat')).toHaveTextContent('按住说话');
    expect(screen.queryByTestId('ai-chat-input')).toBeNull();
  });

  it('没有配置模型：发送后直接提示去设置添加', async () => {
    const user = userEvent.setup();
    render(<AiChatPane />);

    await user.type(screen.getByTestId('ai-chat-input'), '解释一下{Enter}');

    expect(screen.getByText('解释一下')).toBeInTheDocument();
    expect(screen.getByText(/设置 → AI 模型/)).toBeInTheDocument();
  });

  it('有模型：显示流式正文，思考过程默认收起且可展开', async () => {
    useAiModelsStore.setState({ models: [MODEL], activeId: MODEL.id });
    const user = userEvent.setup();
    render(<AiChatPane />);

    await user.type(screen.getByTestId('ai-chat-input'), '解释一下当前模块{Enter}');
    const requestId = await waitFor(() => {
      const id = useChatStore.getState().activeRequestId;
      expect(id).toBeTruthy();
      return id as string;
    });

    act(() =>
      useChatStore.getState().handleEvent({
        requestId: requestId,
        kind: 'delta',
        reasoning: '先看模块类型',
      }),
    );
    act(() =>
      useChatStore.getState().handleEvent({
        requestId: requestId,
        kind: 'delta',
        content: '这是一个**点击**模块。',
      }),
    );

    const thinking = screen.getByRole('button', { name: /思考过程/ });
    expect(thinking).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('先看模块类型')).toBeNull();
    await user.click(thinking);
    expect(thinking).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('先看模块类型')).toBeVisible();
    expect(screen.getByText('点击')).toBeInTheDocument();

    act(() =>
      useChatStore.getState().handleEvent({
        requestId: requestId,
        kind: 'done',
        finishReason: 'stop',
      }),
    );
    await waitFor(() => expect(screen.queryByTestId('ai-chat-stop')).toBeNull());
    expect(useChatStore.getState().messages.at(-1)?.streaming).toBe(false);
  });

  it('忙时同一个圆形按钮切换为停止，Enter 仍可排队并转为引导', async () => {
    useAiModelsStore.setState({ models: [MODEL], activeId: MODEL.id });
    const user = userEvent.setup();
    render(<AiChatPane />);
    const input = screen.getByTestId('ai-chat-input');
    expect(screen.queryByRole('list', { name: '待执行任务' })).toBeNull();
    await user.type(input, '查画质{Enter}');
    const first = useChatStore.getState().tasks.active?.id;
    expect(first).toBeTruthy();
    const stop = screen.getByTestId('ai-chat-stop');
    expect(stop).toHaveClass('size-6', 'rounded-full', 'bg-raised');
    expect(screen.queryByTestId('ai-chat-send')).toBeNull();
    expect(screen.queryByRole('button', { name: '发送方式' })).toBeNull();

    await user.type(input, '只看不改{Enter}');
    expect(screen.getByRole('list', { name: '待执行任务' })).toHaveTextContent('只看不改');
    expect(screen.getByTestId('ai-chat-stop')).toBe(stop);
    await user.click(screen.getByRole('button', { name: '引导：只看不改' }));
    expect(screen.getByRole('status')).toHaveTextContent('引导待生效');
    expect(screen.queryByRole('list', { name: '待执行任务' })).toBeNull();
    expect(useChatStore.getState().tasks.active?.id).toBe(first);
  });

  it('同一个圆形按钮在停止态点击后恢复为发送态', async () => {
    useAiModelsStore.setState({ models: [MODEL], activeId: MODEL.id });
    const cancel = vi.spyOn(useChatStore.getState(), 'cancel').mockImplementation(() => {
      useChatStore.setState({ busy: false, streamingId: null, activeRequestId: null });
    });
    const user = userEvent.setup();
    render(<AiChatPane />);
    const sameButton = screen.getByTestId('ai-chat-send');
    await user.type(screen.getByTestId('ai-chat-input'), '查画质{Enter}');

    expect(screen.getByTestId('ai-chat-stop')).toBe(sameButton);
    expect(screen.queryByTestId('ai-chat-send')).toBeNull();
    await user.click(sameButton);

    expect(cancel).toHaveBeenCalledOnce();
    expect(screen.getByTestId('ai-chat-send')).toBe(sameButton);
    expect(screen.queryByTestId('ai-chat-stop')).toBeNull();
    cancel.mockRestore();
  });

  it('点击模型浮层可切换当前模型', async () => {
    const other = { ...MODEL, id: 'm2', label: 'GPT-4o', model: 'gpt-4o' };
    useAiModelsStore.setState({ models: [MODEL, other], activeId: MODEL.id });
    const user = userEvent.setup();
    render(<AiChatPane />);

    await user.click(screen.getByTestId('ai-model-select'));
    expect(screen.getByTestId('ai-model-menu')).toBeInTheDocument();
    await user.click(screen.getByRole('menuitemradio', { name: 'GPT-4o' }));
    expect(useAiModelsStore.getState().activeId).toBe('m2');
  });

  it('点击模型浮层展示推理等级，可设为关闭思考并持久化', async () => {
    useAiModelsStore.setState({ models: [MODEL], activeId: MODEL.id });
    const user = userEvent.setup();
    render(<AiChatPane />);

    await user.click(screen.getByTestId('ai-model-select'));
    expect(screen.getByTestId('ai-model-menu')).toBeInTheDocument();
    expect(screen.getByText('推理等级')).toBeInTheDocument();
    for (const label of ['默认', '关闭', '低', '中', '高', '极高']) {
      expect(screen.getByRole('menuitemradio', { name: label })).toBeInTheDocument();
    }

    await user.click(screen.getByRole('menuitemradio', { name: '关闭' }));
    expect(useAiModelsStore.getState().models[0]?.reasoningEffort).toBe('off');
    expect(screen.queryByTestId('ai-model-menu')).toBeNull();
    expect(screen.getByTestId('ai-model-select')).toHaveTextContent('关闭');
  });

  it('工具调用以卡片显示；截图卡片带设备画面', () => {
    useChatStore.setState({
      messages: [
        {
          id: 1,
          role: 'tool',
          text: '已截取当前画面',
          reasoning: '',
          streaming: false,
          error: null,
          tool: {
            name: 'capture_screen',
            label: '查看设备画面',
            detail: '1920x1080',
            image: 'data:image/jpeg;base64,AAAA',
            status: 'done',
          },
        },
      ],
    });
    render(<AiChatPane />);

    expect(screen.getByTestId('ai-tool-card')).toBeInTheDocument();
    expect(screen.getByText('查看设备画面')).toBeInTheDocument();
    expect(screen.getByAltText('设备画面截图')).toBeInTheDocument();
  });

  it('历史会话抽屉：可打开 / 新建对话 / 从历史恢复', async () => {
    const user = userEvent.setup();
    useChatStore.setState({
      history: [
        {
          id: 7,
          title: '之前的对话',
          messages: [{ id: 1, role: 'user', text: '旧问题', reasoning: '', streaming: false, error: null }],
          updatedAt: Date.now(),
        },
      ],
    });
    render(<AiChatPane />);

    await user.click(screen.getByRole('button', { name: '历史会话' }));
    expect(screen.getByTestId('ai-history-drawer')).toBeInTheDocument();
    expect(screen.getByText('之前的对话')).toBeInTheDocument();

    await user.click(screen.getByText('之前的对话'));
    expect(screen.getByText('旧问题')).toBeInTheDocument();
  });

  it('加号留在输入框底部，打开的菜单以输入框为锚点向上展开', async () => {
    const user = userEvent.setup();
    render(<AiChatPane />);
    const composer = screen.getByTestId('ai-chat-composer');
    const add = screen.getByRole('button', { name: '添加' });

    expect(composer).toHaveClass('relative');
    expect(composer).toContainElement(add);
    expect(screen.queryByTestId('ai-composer-menu')).toBeNull();

    await user.click(add);

    const menu = screen.getByRole('menu', { name: '会话指令' });
    expect(composer).toContainElement(menu);
    expect(menu).toHaveClass('absolute', 'left-2', 'right-2', 'bottom-[calc(100%+0.5rem)]');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(add).toHaveAttribute('aria-expanded', 'true');
  });

  it('加号和斜杠共用同一个指令菜单，包含截图、插件与演练模式', async () => {
    const user = userEvent.setup();
    render(<AiChatPane />);
    const composer = screen.getByTestId('ai-chat-composer');
    const voice = screen.getByRole('button', { name: '开始听写' });
    const add = screen.getByRole('button', { name: '添加' });

    await user.click(add);
    const menu = screen.getByRole('menu', { name: '会话指令' });
    expect(screen.getByRole('menuitem', { name: /^截图/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /^插件/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /^新对话/ })).toBeInTheDocument();
    expect(screen.queryByRole('menuitemcheckbox', { name: '语音输入' })).toBeNull();
    expect(screen.queryByRole('menuitemcheckbox', { name: '连续语音' })).toBeNull();
    expect(composer).toContainElement(voice);
    expect(menu).not.toContainElement(voice);
    expect(screen.getByRole('menuitemcheckbox', { name: /演练模式/ })).toHaveAttribute(
      'aria-checked',
      'false',
    );

    await user.click(screen.getByRole('menuitemcheckbox', { name: /演练模式/ }));
    expect(useDryRunStore.getState().enabled).toBe(true);
    expect(screen.queryByTestId('ai-composer-menu')).toBeNull();
    expect(screen.getByRole('button', { name: '关闭演练模式' })).toBeInTheDocument();
  });

  it('插件标签与演练标签在同一工具栏，关闭插件只用标签上的关闭按钮', async () => {
    useDryRunStore.setState({ enabled: true });
    const user = userEvent.setup();
    render(<AiChatPane />);
    const add = screen.getByRole('button', { name: '添加' });
    await user.click(add);
    await user.click(screen.getByRole('menuitem', { name: /^插件/ }));

    const plugin = screen.getByRole('button', { name: '关闭插件模式' });
    const dryRun = screen.getByRole('button', { name: '关闭演练模式' });
    expect(plugin).toHaveTextContent('插件模式');
    expect(plugin.parentElement).toBe(dryRun.parentElement);
    await user.click(add);
    expect(within(screen.getByRole('menu')).queryByText(/插件/)).toBeNull();

    await user.click(plugin);
    expect(screen.queryByTestId('ai-plugin-mode')).toBeNull();
    expect(screen.getByTestId('ai-chat-input')).toHaveAttribute('placeholder', '发消息或创建任务，/ 调用指令');
    expect(useDryRunStore.getState().enabled).toBe(true);
    await user.click(add);
    expect(screen.getByRole('menuitem', { name: /^插件/ })).toBeInTheDocument();
  });

  it('输入斜杠与点击加号展开同一个菜单', async () => {
    const user = userEvent.setup();
    render(<AiChatPane />);
    const add = screen.getByRole('button', { name: '添加' });
    const input = screen.getByTestId('ai-chat-input');

    await user.type(input, '/');
    expect(screen.getByTestId('ai-composer-menu')).toBeInTheDocument();
    expect(screen.getByRole('menu', { name: '会话指令' })).toBeInTheDocument();
    expect(add).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('ai-composer-menu')).toBeNull();
    expect(add).toHaveAttribute('aria-expanded', 'false');

    await user.click(add);
    expect(screen.getByTestId('ai-composer-menu')).toBeInTheDocument();
    expect(add).toHaveAttribute('aria-expanded', 'true');
  });

  it('可从加号菜单添加当前设备截图，预览、移除并发送给模型', async () => {
    const image = 'data:image/jpeg;base64,FRAME';
    useAiModelsStore.setState({ models: [MODEL], activeId: MODEL.id });
    useDeviceStore.setState({ activeId: 'dev-1' });
    grantEgressConsent(MODEL.baseUrl, 'screen');
    vi.mocked(fetchFrameDataUrl).mockResolvedValue(image);
    const user = userEvent.setup();
    render(<AiChatPane />);

    await user.click(screen.getByRole('button', { name: '添加' }));
    await user.click(screen.getByRole('menuitem', { name: /^截图/ }));
    const attachment = await screen.findByTestId('ai-screenshot-attachment');
    expect(attachment).toContainElement(screen.getByAltText('待发送设备截图'));
    expect(screen.getByAltText('待发送设备截图')).toHaveAttribute('src', image);
    expect(screen.getByTestId('ai-chat-send')).toBeEnabled();

    await user.click(screen.getByRole('button', { name: '移除截图' }));
    expect(screen.queryByTestId('ai-screenshot-attachment')).toBeNull();
    expect(screen.getByTestId('ai-chat-send')).toBeDisabled();

    await user.click(screen.getByRole('button', { name: '添加' }));
    await user.click(screen.getByRole('menuitem', { name: /^截图/ }));
    await screen.findByTestId('ai-screenshot-attachment');
    await user.click(screen.getByTestId('ai-chat-send'));

    expect(useChatStore.getState().messages[0]).toMatchObject({
      role: 'user',
      text: '',
      images: [image],
    });
    await waitFor(() => expect(aiChat).toHaveBeenCalled());
    const params = vi.mocked(aiChat).mock.calls.at(-1)![0];
    const sent = params.messages.find((message) => message.role === 'user' && Array.isArray(message.content));
    expect(sent?.content).toEqual([{ type: 'image_url', image_url: { url: image } }]);
    expect(screen.queryByTestId('ai-screenshot-attachment')).toBeNull();
    expect(screen.getByAltText('随消息发送的截图')).toHaveAttribute('src', image);

    const requestId = await waitFor(() => {
      const id = useChatStore.getState().activeRequestId;
      expect(id).toBeTruthy();
      return id as string;
    });
    act(() =>
      useChatStore.getState().handleEvent({
        requestId,
        kind: 'done',
        content: '看到了',
        finishReason: 'stop',
      }),
    );
    await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
  });

  it('在输入框粘贴剪贴板图片会生成截图附件并发送给模型', async () => {
    const file = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'clipboard.png', {
      type: 'image/png',
    });
    useAiModelsStore.setState({ models: [MODEL], activeId: MODEL.id });
    grantEgressConsent(MODEL.baseUrl, 'screen');
    const user = userEvent.setup();
    render(<AiChatPane />);
    const input = screen.getByTestId('ai-chat-input');

    fireEvent.paste(input, {
      clipboardData: {
        items: [{ kind: 'file', type: 'image/png', getAsFile: () => file }],
        files: [file],
      },
    });

    const attachment = await screen.findByTestId('ai-screenshot-attachment');
    const preview = within(attachment).getByAltText('待发送设备截图');
    const pasted = preview.getAttribute('src');
    expect(pasted).toMatch(/^data:image\/png;base64,/);
    expect(input).toHaveValue('');
    expect(screen.getByTestId('ai-chat-send')).toBeEnabled();

    await user.click(screen.getByTestId('ai-chat-send'));
    await waitFor(() => expect(aiChat).toHaveBeenCalled());
    const params = vi.mocked(aiChat).mock.calls.at(-1)![0];
    const sent = params.messages.find((message) => message.role === 'user' && Array.isArray(message.content));
    expect(sent?.content).toEqual([{ type: 'image_url', image_url: { url: pasted } }]);
    expect(useChatStore.getState().messages[0]).toMatchObject({
      role: 'user',
      text: '',
      images: [pasted],
    });

    const requestId = await waitFor(() => {
      const id = useChatStore.getState().activeRequestId;
      expect(id).toBeTruthy();
      return id as string;
    });
    act(() =>
      useChatStore.getState().handleEvent({
        requestId,
        kind: 'done',
        content: '看到了',
        finishReason: 'stop',
      }),
    );
    await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
  });

  it('输入 / 打开指令菜单，选择插件进入插件模式并在发送时启用插件工具', async () => {
    useAiModelsStore.setState({ models: [MODEL], activeId: MODEL.id });
    const user = userEvent.setup();
    render(<AiChatPane />);
    const input = screen.getByTestId('ai-chat-input');

    await user.type(input, '帮我做一个工具 /');
    expect(screen.getByRole('menu', { name: '会话指令' })).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: /^插件/ }));

    expect(screen.queryByRole('menu', { name: '会话指令' })).toBeNull();
    expect(screen.getByTestId('ai-plugin-mode')).toHaveTextContent('插件模式');
    expect(input).toHaveValue('帮我做一个工具 ');
    expect(input).toHaveAttribute('placeholder', '描述要创建的插件…');

    await user.type(input, '统计红点{Enter}');
    await waitFor(() => expect(aiChat).toHaveBeenCalled());
    const params = vi.mocked(aiChat).mock.calls.at(-1)![0];
    const names = (params.tools ?? []).map(
      (tool) => (tool as { function?: { name?: string } }).function?.name,
    );
    expect(names).toEqual(expect.arrayContaining(['create_plugin', 'list_plugins', 'run_plugin']));
    const system = params.messages[0]?.content;
    expect(typeof system === 'string' && system.includes('插件模式')).toBe(true);

    const requestId = await waitFor(() => {
      const id = useChatStore.getState().activeRequestId;
      expect(id).toBeTruthy();
      return id as string;
    });
    act(() =>
      useChatStore.getState().handleEvent({
        requestId,
        kind: 'done',
        content: '已创建',
        finishReason: 'stop',
      }),
    );
    await waitFor(() => expect(useChatStore.getState().busy).toBe(false));
  });

  it('已安装的扩展命令不会出现在聊天的加号或斜杠菜单', async () => {
    vi.mocked(listExtensions).mockResolvedValue({
      root: '',
      extensions: [
        {
          id: 'gamepilot.demo',
          name: 'Demo',
          version: '1.0.0',
          manifestVersion: 2,
          apiVersion: 1,
          engines: { gamepilot: '>=0.2.0' },
          platforms: ['windows-x64'],
          enabled: true,
          installed: true,
          commands: [{ id: 'demo', title: '演示插件' }],
          views: [{ id: 'main', title: '演示插件' }],
          runtime: { type: 'python', status: 'inactive' },
        },
      ],
    });
    const user = userEvent.setup();
    render(<AiChatPane />);
    const input = screen.getByTestId('ai-chat-input');
    await user.click(screen.getByRole('button', { name: '添加' }));
    expect(within(screen.getByTestId('ai-composer-menu')).queryByText('演示插件')).toBeNull();
    await user.type(input, '/demo');
    expect(screen.queryByTestId('ai-composer-menu')).toBeNull();
    expect(input).toHaveValue('/demo');
    expect(runExtensionCommand).not.toHaveBeenCalled();
  });

  it('连续听写收进听写条，演练状态仍可在外面直接关闭', async () => {
    const user = userEvent.setup();
    useDryRunStore.setState({ enabled: true, markers: {} });
    useVoiceStore.setState({ recording: false, transcribing: false, continuous: true, analyser: null });
    render(<AiChatPane />);
    const composer = screen.getByTestId('ai-chat-composer');
    const conversation = screen.getByTestId('ai-voice-conversation');
    const stopConversation = screen.getByRole('button', { name: '结束听写' });
    const dryRun = screen.getByRole('button', { name: '关闭演练模式' });

    expect(composer).toContainElement(conversation);
    expect(composer).toContainElement(stopConversation);
    expect(composer).toContainElement(dryRun);
    expect(screen.queryByTestId('ai-composer-menu')).toBeNull();
    expect(screen.queryByRole('button', { name: '关闭连续语音' })).toBeNull();
    expect(screen.getAllByText('演练模式')).toHaveLength(1);
    expect(screen.queryByTestId('ai-voice-mode')).toBeNull();
    expect(screen.queryByRole('button', { name: '开始电话模式' })).toBeNull();

    await user.click(dryRun);
    expect(useDryRunStore.getState().enabled).toBe(false);
    expect(screen.queryByRole('button', { name: '关闭演练模式' })).toBeNull();
    expect(screen.getByTestId('ai-voice-conversation')).toBeInTheDocument();

    await user.click(stopConversation);
    expect(useVoiceStore.getState().continuous).toBe(false);
    expect(screen.queryByTestId('ai-voice-conversation')).toBeNull();
    expect(screen.getByRole('button', { name: '开始听写' })).toBeInTheDocument();
  });

  it('双工执行时回车可以提交指令，不受普通会话 busy 限制', async () => {
    useChatStore.setState({ busy: true });
    useLiveVideoStore.setState({ active: true, phase: 'acting', activity: '执行中' });
    const submit = vi.spyOn(useLiveVideoStore.getState(), 'submitInstruction').mockImplementation(() => undefined);
    render(<AiChatPane />);
    await userEvent.type(screen.getByTestId('ai-chat-input'), '改为打开背包{Enter}');
    expect(submit).toHaveBeenCalledWith('改为打开背包');
    expect(screen.getByTestId('ai-chat-input')).toHaveValue('');
    submit.mockRestore();
  });

  it('双工通话常驻角色、字幕和挂断控制，不叠加普通会话入口', () => {
    useLiveVideoStore.setState({ active: true, phase: 'listening', apiKey: 'test' });
    render(<AiChatPane />);

    expect(screen.getByTestId('ai-live-voice-conversation')).toHaveAttribute('data-phase', 'listening');
    expect(screen.getByRole('status')).toHaveTextContent('正在听…');
    expect(screen.getByRole('button', { name: '结束音视频双工' })).toBeInTheDocument();
    expect(screen.queryByTestId('ai-voice-conversation')).toBeNull();
    const transcript = screen.getByTestId('ai-live-transcript');
    const avatar = screen.getByTestId('ai-live-avatar');
    const controls = screen.getByTestId('ai-live-voice-conversation');
    expect(avatar).toHaveAttribute('data-phase', 'listening');
    expect(avatar.compareDocumentPosition(transcript) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(transcript.compareDocumentPosition(controls) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('group', { name: '设备操作' })).toBeNull();
    expect(screen.queryByText(/轮 ·/)).toBeNull();
    expect(screen.queryByText('从一个想法开始')).toBeNull();
    expect(screen.queryByTestId('ai-voice-mode')).toBeNull();
  });

  it('双工通话可手动切换领航员和小猫形象，并记住选择', async () => {
    const user = userEvent.setup();
    useLiveVideoStore.setState({ active: true, phase: 'listening' });
    const { unmount } = render(<AiChatPane />);
    const switcher = screen.getByRole('group', { name: '对话形象' });
    const avatar = screen.getByTestId('ai-live-avatar');
    expect(avatar).toHaveAttribute('data-kind', 'cat');
    expect(within(switcher).getByRole('button', { name: '小猫' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(within(switcher).getByRole('button', { name: '领航员' }));
    expect(screen.getByTestId('ai-live-avatar')).toBe(avatar);
    expect(avatar).toHaveAttribute('data-kind', 'pilot');
    expect(avatar.querySelector('svg.ai-live-avatar__fallback')).not.toBeNull();
    expect(within(switcher).getByRole('button', { name: '领航员' })).toHaveAttribute('aria-pressed', 'true');
    expect(window.localStorage.getItem('gamepilot.ai-avatar-character.v1')).toBe('pilot');

    unmount();
    render(<AiChatPane />);
    expect(screen.getByTestId('ai-live-avatar')).toHaveAttribute('data-kind', 'pilot');
  });

  it('点击反馈在通话上方独立展示，不混入听说状态、字幕或输入框', () => {
    const feedback = '已发送点击 · 画面无明显变化';
    useLiveVideoStore.setState({ active: true, phase: 'listening' });
    render(<AiChatPane />);
    const avatar = screen.getByTestId('ai-live-avatar');
    act(() => useLiveVideoStore.setState({
      phase: 'speaking',
      feedback,
      transcript: [
        { id: 'u1', role: 'user', text: '点一下背包', final: true },
        { id: 'a1', role: 'assistant', text: '好，我看看', final: false },
      ],
    }));

    const log = screen.getByRole('log', { name: '双工对话记录' });
    const card = screen.getByRole('group', { name: '设备操作' });
    const voice = screen.getByRole('group', { name: '音视频双工' });
    expect(log).toHaveTextContent('点一下背包');
    expect(log).toHaveTextContent('好，我看看');
    expect(log).not.toContainElement(avatar);
    expect(screen.getByTestId('ai-live-avatar')).toBe(avatar);
    expect(avatar).toHaveAttribute('data-phase', 'speaking');
    expect(screen.getByText(feedback)).toBeInTheDocument();
    expect(card).toHaveTextContent(feedback);
    expect(log).not.toHaveTextContent(feedback);
    expect(voice).not.toHaveTextContent(feedback);
    expect(screen.getByTestId('ai-chat-composer')).not.toHaveTextContent(feedback);
    act(() => useLiveVideoStore.setState({ phase: 'listening' }));
    expect(screen.getByRole('status')).toHaveTextContent(/^正在听…$/);
    expect(voice).not.toHaveTextContent(feedback);
    expect(card).toHaveTextContent(feedback);
  });

  it('按住键和反馈可同时保留，用户仍可在 AI 说话时停止任务', async () => {
    useLiveVideoStore.setState({
      active: true, phase: 'speaking', activity: '按住 W', feedback: '目标不在前台',
    });
    const interrupt = vi.spyOn(useLiveVideoStore.getState(), 'interrupt').mockImplementation(() => undefined);
    render(<AiChatPane />);
    const operations = screen.getByRole('group', { name: '设备操作' });
    expect(operations).toHaveTextContent('按住 W');
    expect(operations).toHaveTextContent('目标不在前台');
    expect(screen.getByRole('status')).toHaveTextContent(/^AI 说话中…$/);
    await userEvent.click(screen.getByRole('button', { name: '停止当前任务' }));
    expect(interrupt).toHaveBeenCalledOnce();
    interrupt.mockRestore();
  });

  it('通话输入和普通草稿互不影响，挂断后恢复聊天', async () => {
    const user = userEvent.setup();
    const submit = vi.spyOn(useLiveVideoStore.getState(), 'submitInstruction').mockImplementation(() => undefined);
    render(<AiChatPane />);
    await user.type(screen.getByTestId('ai-chat-input'), '稍后再发');
    act(() => useLiveVideoStore.setState({ active: true, phase: 'listening' }));
    const input = screen.getByRole('textbox', { name: '通话指令' });
    expect(input).toHaveValue('');
    await user.type(input, '先停下');
    await user.click(screen.getByRole('button', { name: '发送指令' }));
    expect(submit).toHaveBeenCalledWith('先停下');
    expect(input).toHaveValue('');
    await user.click(screen.getByRole('button', { name: '结束音视频双工' }));
    expect(screen.queryByTestId('ai-live-call')).toBeNull();
    expect(screen.getByTestId('ai-chat-input')).toHaveValue('稍后再发');
    expect(screen.getByRole('button', { name: '开始电话模式' })).toBeInTheDocument();
    submit.mockRestore();
  });

  it('话筒只开始听写；电话按钮按协议进入电话模式', async () => {
    const user = userEvent.setup();
    useAiModelsStore.setState({ models: [MODEL], activeId: MODEL.id });
    useVoiceStore.setState({
      protocol: 'auto',
      model: 'whisper-1',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-voice',
    });
    useLiveVideoStore.setState({ apiKey: 'live-key' });
    const startVoice = vi.spyOn(useVoiceStore.getState(), 'toggleContinuous').mockImplementation(() => undefined);
    const startLive = vi.spyOn(useLiveVideoStore.getState(), 'start').mockResolvedValue(undefined);
    render(<AiChatPane />);

    const composer = screen.getByTestId('ai-chat-composer');
    const voiceEntry = screen.getByTestId('ai-voice-entry');
    const voice = screen.getByRole('button', { name: '开始听写' });
    const phone = screen.getByRole('button', { name: '开始电话模式' });
    expect(composer).toContainElement(voiceEntry);
    expect(voiceEntry).toContainElement(voice);
    expect(voiceEntry).toContainElement(phone);
    expect(voice.compareDocumentPosition(phone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId('ai-voice-mode')).toBeNull();
    expect(screen.queryByRole('combobox', { name: '语音模式' })).toBeNull();

    await user.click(voice);
    expect(startVoice).toHaveBeenCalledOnce();
    expect(startLive).not.toHaveBeenCalled();
    await user.click(phone);
    expect(startLive).toHaveBeenCalledOnce();
    expect(startVoice).toHaveBeenCalledOnce();
    startVoice.mockRestore();
    startLive.mockRestore();
  });

  it('听写结果只追加进主输入框供编辑，不自动发送；发送走 Agent 并清掉听写气泡', async () => {
    const user = userEvent.setup();
    useAiModelsStore.setState({ models: [MODEL], activeId: MODEL.id });
    const send = vi.spyOn(useChatStore.getState(), 'send').mockImplementation(() => undefined);
    const submitTask = vi.spyOn(useChatStore.getState(), 'submitTask').mockReturnValue({
      status: 'running', taskId: 'task-1', completion: Promise.resolve({ status: 'completed', text: '' }),
    } as never);
    render(<AiChatPane />);
    const input = screen.getByTestId('ai-chat-input');
    await user.type(input, '前缀');
    act(() => useVoiceStore.setState({ dictationText: '打开设置', lastDictation: '打开设置' }));
    await waitFor(() => expect(input).toHaveValue('前缀 打开设置'));
    expect(useVoiceStore.getState().dictationText).toBe('');
    expect(useVoiceStore.getState().lastDictation).toBe('打开设置');
    expect(send).not.toHaveBeenCalled();
    expect(submitTask).not.toHaveBeenCalled();

    await user.type(input, '{Enter}');
    expect(submitTask).toHaveBeenCalledWith(expect.objectContaining({ text: '前缀 打开设置' }), 'queue');
    expect(useVoiceStore.getState().lastDictation).toBe('');
    expect(input).toHaveValue('');
    submitTask.mockRestore();
    send.mockRestore();
  });

  it('听写中主输入框预览已输入内容加实时字幕，发送键不提交', () => {
    useVoiceStore.setState({ recording: true, transcribing: false, liveText: '正在说的话' });
    render(<AiChatPane />);
    const input = screen.getByTestId('ai-chat-input');
    expect(input).toHaveValue('正在说的话');
    expect(input).toHaveAttribute('readonly');
  });

  it('HTTP LLM + 后台 Agent 也能点电话进入 HTTP 单工直控；主输入框回车只进 Agent，不自动开电话', async () => {
    const user = userEvent.setup();
    useVoiceModelStore.setState({ protocol: 'http' });
    useDualBrainStore.setState({ enabled: false });
    useAiModelsStore.setState({ models: [MODEL], activeId: MODEL.id });
    const httpStart = vi.spyOn(useHttpAutomationStore.getState(), 'start').mockResolvedValue(undefined);
    const liveStart = vi.spyOn(useLiveVideoStore.getState(), 'start').mockResolvedValue(undefined);
    const submitTask = vi.spyOn(useChatStore.getState(), 'submitTask');
    render(<AiChatPane />);

    const phone = screen.getByRole('button', { name: '开始电话模式' });
    await user.click(phone);
    expect(httpStart).toHaveBeenCalledWith(true);
    expect(liveStart).not.toHaveBeenCalled();
    httpStart.mockRestore();
    liveStart.mockRestore();

    // Typing in the main composer is a normal Agent message now, even in direct mode.
    useDualBrainStore.setState({ enabled: true });
    await user.type(screen.getByTestId('ai-chat-input'), '打开设置{Enter}');
    expect(submitTask).toHaveBeenCalledWith(expect.objectContaining({ text: '打开设置' }), 'queue');
    expect(httpStart).not.toHaveBeenCalled();
    submitTask.mockRestore();
  });

  it('加号菜单支持点击外部和 Esc 关闭，Esc 后焦点回到加号', async () => {
    const user = userEvent.setup();
    render(<AiChatPane />);
    const add = screen.getByRole('button', { name: '添加' });

    await user.click(add);
    await user.click(screen.getByTestId('ai-chat-input'));
    expect(screen.queryByTestId('ai-composer-menu')).toBeNull();

    await user.click(add);
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('ai-composer-menu')).toBeNull();
    expect(add).toHaveFocus();
  });

  it('右上角新对话仍会清空当前消息', async () => {
    const user = userEvent.setup();
    useChatStore.setState({
      messages: [{ id: 1, role: 'user', text: '旧消息', reasoning: '', streaming: false, error: null }],
    });
    render(<AiChatPane />);

    await user.click(screen.getByRole('button', { name: '新建对话' }));
    expect(useChatStore.getState().messages).toHaveLength(0);
    expect(useChatStore.getState().history[0]?.title).toBe('旧消息');
  });

  it('read_workflow 工具卡：展示步骤/识别器结构与展开按钮，而不是截断两行', () => {
    const text = JSON.stringify({
      steps: [
        { id: 't', type: 'manual', params: {} },
        { id: 'c', type: 'click', params: { rec: '挑战' } },
      ],
      recognizers: ['挑战', '确定', '很长'.repeat(40)],
    });
    useChatStore.setState({
      messages: [
        {
          id: 1,
          role: 'tool',
          text,
          reasoning: '',
          streaming: false,
          error: null,
          tool: {
            name: 'read_workflow',
            label: '读取当前工作流',
            detail: '2 个模块 · 2 个识别器',
            status: 'done',
          },
        },
      ],
    });
    render(<AiChatPane />);

    expect(screen.getByText(/步骤 2 个 · 识别器 3 个/)).toBeInTheDocument();
    expect(screen.getByText('挑战')).toBeInTheDocument();
    expect(screen.getByText('展开全部')).toBeInTheDocument();
  });
});
