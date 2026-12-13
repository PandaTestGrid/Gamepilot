import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRealtimeKeyboard } from './use-realtime-keyboard';
import { useDeviceStore } from '@/stores/device.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { useUiStore } from '@/stores/ui.store';
import { useTargetScreenEditStore } from '@/stores/targetScreenEdit.store';
const { send, dispose } = vi.hoisted(() => ({
  send: vi.fn(() => Promise.resolve(true)),
  dispose: vi.fn(() => Promise.resolve(true)),
}));
vi.mock('@/lib/input/realtime-input', () => ({ createRealtimeInput: vi.fn(() => ({ send, dispose })) }));
function View(): React.ReactNode {
  useRealtimeKeyboard();
  return (
    <>
      <div data-screen-device="android:a" tabIndex={0}>
        game
      </div>
      <input aria-label="local" />
    </>
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  useTargetScreenEditStore.getState().setEditing(null);
  useDeviceStore.setState({
    activeId: 'android:a',
    devices: [
      {
        id: 'android:a',
        name: 'Android',
        uri: 'android:a',
        kind: 'android',
        status: 'connected',
        resolution: [720, 1280],
        fps: 30,
      },
    ],
  });
  useUiStore.setState({ controlMode: true, recordMode: 'off' });
  useKeyboardMapStore.setState({ enabled: false, editing: false });
});
describe('physical Android keyboard', () => {
  it('locks only the edited device, disposes held keys, and resumes after cleanup', () => {
    render(<View />);
    act(() => screen.getByText('game').focus());
    act(() => { useTargetScreenEditStore.getState().setEditing('other'); });
    fireEvent.keyDown(window, { key: 'a', code: 'KeyA' });
    expect(send).toHaveBeenCalledTimes(1);
    const previousDisposals = dispose.mock.calls.length;
    let cleanup!: () => void;
    act(() => { cleanup = useTargetScreenEditStore.getState().setEditing('android:a'); });
    expect(dispose.mock.calls.length).toBe(previousDisposals + 1);
    send.mockClear();
    fireEvent.keyDown(window, { key: 'b', code: 'KeyB' });
    fireEvent.keyUp(window, { key: 'a', code: 'KeyA' });
    expect(send).not.toHaveBeenCalled();
    act(() => cleanup());
    fireEvent.keyDown(window, { key: 'b', code: 'KeyB' });
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('focuses only the device viewport and sends down/repeat/up without batching', () => {
    render(<View />);
    act(() => screen.getByText('game').focus());
    fireEvent.keyDown(window, { key: 'a', code: 'KeyA' });
    fireEvent.keyDown(window, { key: 'a', code: 'KeyA', repeat: true });
    fireEvent.keyUp(window, { key: 'a', code: 'KeyA' });
    expect(send.mock.calls).toEqual([
      [{ type: 'key', phase: 'down', keycode: 29, repeat: 0, metastate: 0 }],
      [{ type: 'key', phase: 'down', keycode: 29, repeat: 1, metastate: 0 }],
      [{ type: 'key', phase: 'up', keycode: 29, metastate: 0 }],
    ]);
  });
  it('does not steal local forms and releases on focus change', () => {
    render(<View />);
    act(() => screen.getByText('game').focus());
    fireEvent.keyDown(window, { key: 'Shift', code: 'ShiftLeft', shiftKey: true });
    act(() => screen.getByRole('textbox').focus());
    expect(dispose).toHaveBeenCalled();
    send.mockClear();
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'a', code: 'KeyA' });
    expect(send).not.toHaveBeenCalled();
  });
  it('clipboard shortcuts are not also forwarded as Android key presses', () => {
    render(<View />);
    act(() => screen.getByText('game').focus());
    fireEvent.keyDown(window, { key: 'v', code: 'KeyV', ctrlKey: true });
    fireEvent.keyUp(window, { key: 'v', code: 'KeyV', ctrlKey: true });
    expect(send).not.toHaveBeenCalled();
  });
  it('other platforms do not capture clipboard shortcuts', () => {
    useDeviceStore.setState((state) => ({ devices: state.devices.map((device) => ({ ...device, kind: 'ios' })) }));
    render(<View />);
    act(() => screen.getByText('game').focus());
    fireEvent.keyDown(window, { key: 'c', code: 'KeyC', ctrlKey: true });
    expect(send).not.toHaveBeenCalled();
  });
  it('mapping has priority, and disabling control releases the session', () => {
    const view = render(<View />);
    act(() => screen.getByText('game').focus());
    act(() => useKeyboardMapStore.getState().setEnabled(true));
    fireEvent.keyDown(window, { key: 'a', code: 'KeyA' });
    expect(send).not.toHaveBeenCalled();
    expect(dispose).toHaveBeenCalled();
    view.unmount();
  });
});
