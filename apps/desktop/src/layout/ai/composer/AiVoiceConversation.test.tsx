import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AiVoiceConversation } from '@/layout/ai/composer/AiVoiceConversation';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useVoiceModelStore } from '@/stores/voiceModel.store';

const waveform = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock('@/components/ui/live-waveform', () => ({
  LiveWaveform: (props: Record<string, unknown>) => {
    waveform.props = props;
    return <div data-testid="ai-live-waveform" />;
  },
}));

const props = {
  recording: false,
  transcribing: false,
  continuous: false,
  busy: false,
  analyser: null,
  onStartConversation: vi.fn(),
  onStartDuplex: vi.fn(),
  onFinishListening: vi.fn(),
  onStopConversation: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
  useDualBrainStore.setState({ enabled: false });
  waveform.props = null;
  useVoiceModelStore.setState({ protocol: 'realtime' });
});

describe('麦克风语音对话', () => {
  it('听写麦克风右侧显示电话入口，两者分别启动听写和电话模式', async () => {
    const user = userEvent.setup();
    render(<AiVoiceConversation {...props} />);

    const voice = screen.getByRole('button', { name: '开始听写' });
    const phone = screen.getByRole('button', { name: '开始电话模式' });
    expect(voice.parentElement).toBe(phone.parentElement);
    expect(voice.compareDocumentPosition(phone) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId('ai-voice-mode')).toBeNull();

    await user.click(voice);
    expect(props.onStartConversation).toHaveBeenCalledOnce();
    expect(props.onStartDuplex).not.toHaveBeenCalled();
    await user.click(phone);
    expect(props.onStartDuplex).toHaveBeenCalledOnce();
    expect(props.onStartConversation).toHaveBeenCalledOnce();
  });

  it('听音时点击麦克风立即识别，方形按钮才结束整段对话', async () => {
    const user = userEvent.setup();
    const analyser = {} as AnalyserNode;
    render(<AiVoiceConversation {...props} continuous recording analyser={analyser} />);

    expect(screen.getByTestId('ai-voice-conversation')).toHaveAttribute('data-phase', 'listening');
    expect(screen.queryByRole('button', { name: '开始电话模式' })).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('正在听…');
    expect(waveform.props).toEqual(
      expect.objectContaining({
        active: true,
        processing: false,
        analyser,
        barColor: '#c5cad3',
      }),
    );

    await user.click(screen.getByRole('button', { name: '结束收音并识别' }));
    expect(props.onFinishListening).toHaveBeenCalledOnce();
    expect(props.onStopConversation).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '结束听写' }));
    expect(props.onStopConversation).toHaveBeenCalledOnce();
  });

  it('按住说话收音时点击麦克风也会直接结束这段并识别', async () => {
    const user = userEvent.setup();
    render(<AiVoiceConversation {...props} recording analyser={null} />);

    await user.click(screen.getByRole('button', { name: '结束收音并识别' }));
    expect(props.onFinishListening).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: '结束听写' })).toBeNull();
  });

  it('识别和 AI 回复沿用同一个对话条状态', () => {
    const view = render(<AiVoiceConversation {...props} continuous transcribing analyser={null} />);
    expect(screen.getByTestId('ai-voice-conversation')).toHaveAttribute('data-phase', 'transcribing');
    expect(screen.getByRole('status')).toHaveTextContent('识别中…');
    expect(waveform.props).toEqual(expect.objectContaining({ active: false, processing: true }));

    view.rerender(<AiVoiceConversation {...props} continuous busy analyser={null} />);
    expect(screen.getByTestId('ai-voice-conversation')).toHaveAttribute('data-phase', 'replying');
    expect(screen.getByRole('status')).toHaveTextContent('AI 回复中…');
    expect(waveform.props).toEqual(expect.objectContaining({ active: false, processing: true }));
  });

  it('HTTP LLM 也通过电话按钮进入电话模式，不再显示旧的单工自动化入口', async () => {
    useVoiceModelStore.setState({ protocol: 'http' });
    useDualBrainStore.setState({ enabled: true });
    render(<AiVoiceConversation {...props} />);
    const phone = screen.getByRole('button', { name: '开始电话模式' });
    expect(phone).toHaveAttribute('title', expect.stringContaining('HTTP 单工直控'));
    await userEvent.setup().click(phone);
    expect(props.onStartDuplex).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: '开始单工自动化' })).toBeNull();
  });

  it('HTTP LLM + 后台 Agent 时电话按钮仍然存在，点它走同一通电话入口', async () => {
    useVoiceModelStore.setState({ protocol: 'http' });
    useDualBrainStore.setState({ enabled: false });
    render(<AiVoiceConversation {...props} />);

    expect(screen.getByRole('button', { name: '开始听写' })).toBeInTheDocument();
    const phone = screen.getByRole('button', { name: '开始电话模式' });
    await userEvent.setup().click(phone);
    expect(props.onStartDuplex).toHaveBeenCalledOnce();
    expect(props.onStartConversation).not.toHaveBeenCalled();
  });
});
