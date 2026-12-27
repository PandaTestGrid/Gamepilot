import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useChatStore } from '@/stores/chat.store';
import { AiLiveOperations } from './AiLiveOperations';

const userMessage = {
  id: 1,
  role: 'user' as const,
  text: '把手机背景换成海边',
  reasoning: '',
  streaming: false,
  error: null,
};

const toolMessage = {
  id: 2,
  role: 'tool' as const,
  text: '',
  reasoning: '',
  streaming: false,
  error: null,
  tool: { name: 'analyze_screen', label: '分析画面', status: 'running' as const },
};

beforeEach(() => {
  useChatStore.setState({
    messages: [],
    subtask: null,
    tasks: { active: null, queue: [], paused: false },
  });
});

describe('双工通话里的 Agent 任务反馈', () => {
  it('运行中显示任务内容和当前进度，完成后显示 Agent 结果', () => {
    useChatStore.setState({
      tasks: {
        active: {
          id: 'task-1',
          text: '把手机背景换成海边',
          owner: 'duplex-1',
          steerable: true,
          stopping: false,
          steering: false,
        },
        queue: [],
        paused: false,
      },
      messages: [userMessage, toolMessage],
    });
    const { rerender } = render(
      <AiLiveOperations activity="Agent 正在处理任务…" feedback={null} />,
    );

    const card = screen.getByTestId('ai-live-agent-task');
    expect(card).toHaveAttribute('data-status', 'running');
    expect(card).toHaveTextContent('把手机背景换成海边');
    expect(card).toHaveTextContent('分析画面…');
    expect(screen.getByRole('group', { name: '设备操作' })).toHaveTextContent('Agent 正在处理任务…');

    act(() => {
      useChatStore.setState({
        tasks: { active: null, queue: [], paused: false },
        messages: [
          userMessage,
          { ...toolMessage, tool: { ...toolMessage.tool, status: 'done' } },
          {
            id: 3,
            role: 'assistant',
            text: '已经把手机背景换成海边了。',
            reasoning: '',
            streaming: false,
            error: null,
          },
        ],
      });
    });
    rerender(<AiLiveOperations activity={null} feedback="Agent 任务已完成" />);

    const done = screen.getByTestId('ai-live-agent-task');
    expect(done).toHaveAttribute('data-status', 'done');
    expect(done).toHaveTextContent('把手机背景换成海边');
    expect(done).toHaveTextContent('已经把手机背景换成海边了。');
    expect(screen.getByRole('group', { name: '设备操作' })).toHaveTextContent('Agent 任务已完成');
  });

  it('直接设备操作仍只显示动作和反馈', () => {
    render(<AiLiveOperations activity="正在点击画面…" feedback="已发送点击" />);
    expect(screen.queryByTestId('ai-live-agent-task')).toBeNull();
    expect(screen.getByRole('group', { name: '设备操作' })).toHaveTextContent('正在点击画面…');
    expect(screen.getByRole('group', { name: '设备操作' })).toHaveTextContent('已发送点击');
  });
});
