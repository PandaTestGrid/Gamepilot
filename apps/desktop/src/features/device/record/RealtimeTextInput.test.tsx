import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RealtimeTextInput } from './RealtimeTextInput';
const { send, release, dispose } = vi.hoisted(() => ({
  send: vi.fn(() => Promise.resolve(true)),
  release: vi.fn(() => Promise.resolve(true)),
  dispose: vi.fn(() => Promise.resolve(true)),
}));
vi.mock('@/lib/input/realtime-input', () => ({ createRealtimeInput: vi.fn(() => ({ send, release, dispose })) }));
beforeEach(() => {
  vi.clearAllMocks();
});
describe('Android realtime text', () => {
  it('streams committed characters including spaces without an enter/send button', () => {
    render(<RealtimeTextInput deviceId="android:a" />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' ' } });
    expect(send).toHaveBeenCalledWith({ type: 'text', text: ' ' });
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(screen.queryByRole('button', { name: '发送' })).not.toBeInTheDocument();
  });
  it('sends IME only on composition commit and avoids duplicate final input', () => {
    render(<RealtimeTextInput deviceId="android:a" />);
    const input = screen.getByRole('textbox');
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: 'zhong' } });
    expect(send).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input, { data: '中文' });
    fireEvent.change(input, { target: { value: '中文' } });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ type: 'text', text: '中文' });
  });
  it('streams editing key down/up and releases on blur/unmount', () => {
    const view = render(<RealtimeTextInput deviceId="android:a" />);
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Backspace', code: 'Backspace' });
    fireEvent.keyUp(screen.getByRole('textbox'), { key: 'Backspace', code: 'Backspace' });
    expect(send).toHaveBeenNthCalledWith(1, {
      type: 'key',
      phase: 'down',
      keycode: 67,
      repeat: 0,
      metastate: 0,
    });
    expect(send).toHaveBeenNthCalledWith(2, { type: 'key', phase: 'up', keycode: 67, metastate: 0 });
    act(() => {
      fireEvent.blur(screen.getByRole('textbox'));
    });
    expect(release).toHaveBeenCalled();
    view.unmount();
    expect(dispose).toHaveBeenCalled();
  });
});
