import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CatCompanionPane } from './CatCompanionPane';

const mocks = vi.hoisted(() => ({ useVoiceRepeat: vi.fn() }));

vi.mock('./use-voice-repeat', () => ({
  useVoiceRepeat: mocks.useVoiceRepeat,
}));

const start = vi.fn();
const stop = vi.fn();
const cancel = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.useVoiceRepeat.mockReturnValue({ phase: 'idle', analyser: null, start, stop, cancel });
});

describe('小猫互动页', () => {
  it('空闲时展示大号小猫和按住说话入口', () => {
    render(<CatCompanionPane />);
    expect(screen.getByTestId('ai-cat-pane')).toBeInTheDocument();
    const avatar = screen.getByTestId('ai-live-avatar');
    expect(avatar).toHaveAttribute('data-kind', 'cat');
    expect(avatar).toHaveAttribute('data-variant', 'stage');
    expect(avatar).toHaveAttribute('data-phase', 'idle');
    expect(screen.getByTestId('cat-voice-repeat')).toHaveTextContent('按住说话');
  });

  it('按住开始录音，松手或取消会结束', () => {
    render(<CatCompanionPane />);
    const button = screen.getByTestId('cat-voice-repeat');
    fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
    expect(start).toHaveBeenCalledOnce();
    fireEvent.pointerUp(button, { button: 0, pointerId: 1 });
    expect(stop).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
    fireEvent.pointerCancel(button, { pointerId: 1 });
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('录音时睁大眼睛聆听，复读时张嘴说话', () => {
    mocks.useVoiceRepeat.mockReturnValue({ phase: 'recording', analyser: null, start, stop, cancel });
    const { rerender } = render(<CatCompanionPane />);
    expect(screen.getByTestId('ai-live-avatar')).toHaveAttribute('data-phase', 'listening');
    expect(screen.getByTestId('cat-voice-repeat')).toHaveTextContent('正在听…');

    const analyser = {} as AnalyserNode;
    mocks.useVoiceRepeat.mockReturnValue({ phase: 'playing', analyser, start, stop, cancel });
    rerender(<CatCompanionPane />);
    expect(screen.getByTestId('ai-live-avatar')).toHaveAttribute('data-phase', 'speaking');
    expect(screen.getByTestId('cat-voice-repeat')).toHaveTextContent('正在复读…');
  });
});
