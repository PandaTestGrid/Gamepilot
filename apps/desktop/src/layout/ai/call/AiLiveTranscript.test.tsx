import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { AiLiveTranscript } from './AiLiveTranscript';

describe('双工通话字幕', () => {
  it('空通话只保留语音视觉，不再展示普通聊天引导或重复状态', () => {
    render(<AiLiveTranscript entries={[]} phase="connecting" model="MiniCPM-o-5.5" />);
    expect(screen.getByTestId('ai-live-transcript')).toHaveAttribute('data-phase', 'connecting');
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText('从一个想法开始')).toBeNull();
  });

  it('按先后展示双方字幕，并区分临时识别和最终发言', () => {
    render(
      <AiLiveTranscript
        entries={[
          { id: 'u1', role: 'user', text: '打开背包', final: true },
          { id: 'a1', role: 'assistant', text: '好的，已经打开。', final: true },
          { id: 'u2', role: 'user', text: '拿', final: false },
        ]}
        phase="listening"
        model="MiniCPM-o-5.5"
      />,
    );
    const entries = screen.getAllByTestId('live-transcript-entry');
    expect(entries.map((entry) => entry.getAttribute('data-role'))).toEqual(['user', 'assistant', 'user']);
    expect(entries.map((entry) => entry.getAttribute('data-final'))).toEqual(['true', 'true', 'false']);
    expect(screen.getByRole('log', { name: '双工对话记录' })).toContainElement(entries[2]!);
    expect(screen.getByText('MiniCPM-o-5.5')).toBeInTheDocument();
  });

  it('尚未识别出文字的内部占位不显示为噪声发言', () => {
    render(<AiLiveTranscript entries={[{ id: 'u1', role: 'user', text: '', final: false }]} phase="listening" model="m" />);
    expect(screen.queryByText('正在识别')).toBeNull();
    expect(screen.queryAllByTestId('live-transcript-entry')).toHaveLength(0);
  });

  it('本地识别不可用时在字幕区提示，不冒充说话内容', () => {
    const issue = '你的字幕不可用，请重启 GamePilot 更新语音引擎';
    const { rerender } = render(<AiLiveTranscript entries={[]} phase="listening" model="m" issue={issue} />);
    expect(screen.getByRole('alert')).toHaveTextContent(issue);
    expect(screen.getByRole('log')).not.toHaveTextContent(issue);
    rerender(<AiLiveTranscript entries={[]} phase="listening" model="m" />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('只滚动字幕区，回看时暂停跟随，回到底部后恢复', () => {
    const captions = (text: string) => (
      <AiLiveTranscript
        entries={[{ id: 'a1', role: 'assistant', text, final: false }]}
        phase="speaking"
        model="m"
      />
    );
    const { rerender } = render(captions('背'));
    const log = screen.getByRole('log');
    Object.defineProperties(log, {
      clientHeight: { value: 100 },
      scrollHeight: { value: 400 },
    });
    rerender(captions('背包'));
    expect(log.scrollTop).toBe(log.scrollHeight);
    expect(log).toHaveClass('ai-live-transcript-log');
    expect(log).toHaveAttribute('data-fade-top', 'true');
    expect(log).toHaveAttribute('data-fade-bottom', 'false');
    fireEvent.scroll(log, { target: { scrollTop: 40 } });
    rerender(captions('背包在'));
    expect(log.scrollTop).toBe(40);
    expect(log).toHaveAttribute('data-fade-top', 'true');
    expect(log).toHaveAttribute('data-fade-bottom', 'true');
    fireEvent.scroll(log, { target: { scrollTop: 0 } });
    expect(log).toHaveAttribute('data-fade-top', 'false');
    expect(log).toHaveAttribute('data-fade-bottom', 'true');
    fireEvent.scroll(log, { target: { scrollTop: 300 } });
    rerender(captions('背包在右边'));
    expect(log.scrollTop).toBe(log.scrollHeight);
    expect(log).toHaveAttribute('data-fade-top', 'true');
    expect(log).toHaveAttribute('data-fade-bottom', 'false');
  });
});
