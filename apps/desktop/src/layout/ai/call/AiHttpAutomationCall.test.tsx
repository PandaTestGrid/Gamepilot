import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AiHttpAutomationCall } from './AiHttpAutomationCall';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useDryRunStore } from '@/stores/dryRun.store';
import { useHttpAutomationStore } from '@/stores/httpAutomation.store';

vi.mock('@/components/ui/live-waveform', () => ({
  LiveWaveform: () => <div data-testid="ai-live-waveform" />,
}));

const pause = vi.fn();
const resume = vi.fn();
const stop = vi.fn(() => Promise.resolve());
const submit = vi.fn();
const start = vi.fn(() => Promise.resolve());

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
  useAiModelsStore.setState({
    models: [{ id: 'http-model', label: 'Vision', baseUrl: 'https://vision.example/v1', apiKey: '', model: 'vision-pro' }],
    activeId: 'http-model',
  });
  useChatStore.setState({ busy: false, tasks: { active: null, queue: [] }, messages: [] } as never);
  useDualBrainStore.setState({ enabled: true, sessionId: 'http-session', status: 'ready', decision: 'continue', summary: '继续当前目标', error: null });
  useDryRunStore.setState({ enabled: false, markers: {} });
  useHttpAutomationStore.setState({
    active: true, phase: 'listening', sessionId: 'http-1', activity: null, feedback: null,
    liveText: '', listening: true, analyser: null,
    transcript: [{ role: 'user', text: '打开设置' }, { role: 'assistant', text: '已打开设置' }],
    pause, resume, stop, submit, start,
  } as never);
});

function setCall(patch: Record<string, unknown>): void {
  act(() => { useHttpAutomationStore.setState(patch as never); });
}

describe('HTTP LLM 电话界面', () => {
  it('与双工电话同布局：头像、实时字幕（电话对话记录）、波形控制、慢脑状态和输入', () => {
    render(<AiHttpAutomationCall />);
    expect(screen.getByTestId('ai-http-automation-call')).toBeInTheDocument();
    expect(screen.getByTestId('ai-live-avatar')).toHaveAttribute('data-phase', 'listening');
    expect(screen.getByTestId('ai-live-dual-brain')).toHaveTextContent('慢脑：继续当前目标');
    const transcript = screen.getByTestId('ai-live-transcript');
    expect(transcript).toHaveAttribute('data-phase', 'listening');
    const log = screen.getByRole('log', { name: '电话对话记录' });
    expect(log).toHaveTextContent('打开设置');
    expect(log).toHaveTextContent('已打开设置');
    expect(screen.getByText('vision-pro')).toBeInTheDocument();
    expect(screen.getByTestId('ai-http-call-controls')).toHaveAttribute('data-phase', 'listening');
    expect(screen.getByRole('status')).toHaveTextContent('正在听…');
    expect(screen.getByRole('button', { name: '暂停操作' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '结束电话' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '通话指令' })).toBeInTheDocument();
    const avatar = screen.getByTestId('ai-live-avatar');
    expect(avatar.compareDocumentPosition(transcript) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId('ai-voice-conversation')).toBeNull();
  });

  it('暂停/继续、未开麦时补开麦克风、结束电话都走同一套控制', async () => {
    const user = userEvent.setup();
    render(<AiHttpAutomationCall />);

    await user.click(screen.getByRole('button', { name: '暂停操作' }));
    expect(pause).toHaveBeenCalledOnce();
    setCall({ phase: 'paused' });
    expect(screen.getByTestId('ai-http-call-controls')).toHaveAttribute('data-phase', 'idle');
    expect(screen.getByTestId('ai-live-avatar')).toHaveAttribute('data-phase', 'idle');
    expect(screen.getByRole('status')).toHaveTextContent('已暂停');
    await user.click(screen.getByRole('button', { name: '继续操作' }));
    expect(resume).toHaveBeenCalledOnce();

    setCall({ phase: 'listening', listening: false });
    await user.click(screen.getByRole('button', { name: '开启麦克风' }));
    expect(start).toHaveBeenCalledWith(true);

    await user.click(screen.getByRole('button', { name: '结束电话' }));
    expect(stop).toHaveBeenCalledOnce();
  });

  it('快脑/输入错误在字幕区以告警显示，不当成对话内容', () => {
    setCall({ phase: 'error', feedback: '文本包含未转义的引号或多条命令', activity: null, listening: true });
    render(<AiHttpAutomationCall />);
    expect(screen.getByRole('alert')).toHaveTextContent('文本包含未转义的引号或多条命令');
    expect(screen.getByRole('log', { name: '电话对话记录' })).not.toHaveTextContent('未转义');
    expect(screen.getByRole('status')).toHaveTextContent('出错');
    expect(screen.getByTestId('ai-live-avatar')).toHaveAttribute('data-phase', 'error');
  });

  it('输入框发送与实时识别片段都进入同一字幕区', async () => {
    const user = userEvent.setup();
    render(<AiHttpAutomationCall />);
    const input = screen.getByRole('textbox', { name: '通话指令' });
    await user.type(input, '把音量调大');
    await user.click(screen.getByRole('button', { name: '发送指令' }));
    expect(submit).toHaveBeenCalledWith('把音量调大');
    expect(input).toHaveValue('');

    submit.mockClear();
    await user.type(input, '再大一点{Enter}');
    expect(submit).toHaveBeenCalledWith('再大一点');

    setCall({ liveText: '看一下当前画面' });
    const log = screen.getByRole('log', { name: '电话对话记录' });
    await waitFor(() => expect(log).toHaveTextContent('看一下当前画面'));
    expect(screen.getAllByTestId('live-transcript-entry').at(-1)).toHaveAttribute('data-final', 'false');
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(input).toHaveValue('');
  });
});
