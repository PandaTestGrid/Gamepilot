/**
 * 右侧 AI 会话栏：面板头 + 模型切换 + 流式消息（含思考过程）。
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AiChatPane } from '@/layout/ai/AiChatPane';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';
import { useUiStore } from '@/stores/ui.store';

vi.mock('@/lib/rpc', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    aiChat: vi.fn(() => Promise.resolve({ requestId: 'test' })),
    aiChatCancel: vi.fn(() => Promise.resolve({ cancelled: true })),
    onEngineNotification: vi.fn(() => Promise.resolve(() => undefined)),
  };
});

const MODEL = {
  id: 'm1',
  label: 'DeepSeek V3',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: 'sk-test',
  model: 'deepseek-chat',
};

beforeEach(() => {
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
  useUiStore.setState({ chatOpen: true, settingsOpen: false });
});

describe('AI 会话栏', () => {
  it('内容使用黑色画布底，输入区使用深灰面板形成分层', () => {
    render(<AiChatPane />);
    expect(screen.getByTestId('ai-chat-surface')).toHaveClass('bg-canvas');
    expect(screen.getByTestId('ai-chat-composer')).toHaveClass('bg-panel', 'border-t');
    expect(screen.getByTestId('ai-chat-input').parentElement).toHaveClass('bg-canvas', 'rounded-sm');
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

  it('没有配置模型：发送后直接提示去设置添加', async () => {
    const user = userEvent.setup();
    render(<AiChatPane />);

    await user.type(screen.getByTestId('ai-chat-input'), '解释一下{Enter}');

    expect(screen.getByText('解释一下')).toBeInTheDocument();
    expect(screen.getByText(/设置 → AI 模型/)).toBeInTheDocument();
  });

  it('有模型：发送后追加流式消息，增量正文和思考过程都会显示', async () => {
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

    expect(screen.getByText('思考过程')).toBeInTheDocument();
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

  it('有多个模型时头部可切换当前模型', async () => {
    const other = { ...MODEL, id: 'm2', label: 'GPT-4o', model: 'gpt-4o' };
    useAiModelsStore.setState({ models: [MODEL, other], activeId: MODEL.id });
    const user = userEvent.setup();
    render(<AiChatPane />);

    await user.selectOptions(screen.getByTestId('ai-model-select'), 'm2');
    expect(useAiModelsStore.getState().activeId).toBe('m2');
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

  it('输入区：＋新建对话会清空当前消息', async () => {
    const user = userEvent.setup();
    useChatStore.setState({
      messages: [{ id: 1, role: 'user', text: '旧消息', reasoning: '', streaming: false, error: null }],
    });
    render(<AiChatPane />);

    await user.click(screen.getByTestId('ai-new-chat'));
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
