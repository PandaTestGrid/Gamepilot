import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { AiLiveVoiceConversation } from '@/layout/ai/call/AiLiveVoiceConversation';

vi.mock('@/components/ui/live-waveform', () => ({
  LiveWaveform: () => <div data-testid="ai-live-waveform" />,
}));

describe('音视频双工通话控制', () => {
  it('听和说独立于设备操作，打断回复不会挂断通话', () => {
    const onInterrupt = vi.fn();
    const onStop = vi.fn();
    const controls = { analyser: null, onInterrupt, onStop };
    const { rerender } = render(<AiLiveVoiceConversation phase="speaking" {...controls} />);
    expect(screen.getByRole('status')).toHaveTextContent(/^AI 说话中…$/);
    fireEvent.click(screen.getByRole('button', { name: '打断 AI 说话' }));
    expect(onInterrupt).toHaveBeenCalledOnce();
    expect(onStop).not.toHaveBeenCalled();
    rerender(<AiLiveVoiceConversation phase="listening" {...controls} />);
    expect(screen.getByRole('status')).toHaveTextContent(/^正在听…$/);
    expect(screen.queryByRole('button', { name: '打断 AI 说话' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '结束音视频双工' }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it('工具执行时保留停止任务入口和麦克风监听状态', () => {
    render(
      <AiLiveVoiceConversation
        phase="acting"
        analyser={null}
        onInterrupt={vi.fn()}
        onStop={vi.fn()}
      />,
    );

    expect(screen.getByTestId('ai-live-voice-conversation')).toHaveAttribute('data-phase', 'acting');
    expect(screen.getByRole('status')).toHaveTextContent(/^正在听…$/);
    expect(screen.getByRole('button', { name: '停止当前任务' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '结束音视频双工' })).toBeInTheDocument();
  });
});
