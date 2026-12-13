import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AndroidScreenPower } from './AndroidScreenPower';
import { useSessionStore } from '@/stores/session.store';
import type { DeviceKind } from '@/types';
const { power } = vi.hoisted(() => ({ power: vi.fn() }));
vi.mock('@/lib/rpc/devices', () => ({ setAndroidScreenPower: power }));
beforeEach(() => {
  vi.resetAllMocks();
  power.mockResolvedValue({ ok: true });
  useSessionStore.setState({ ready: { a: true }, error: null });
});
describe('Android physical screen controls', () => {
  it.each<DeviceKind>(['ios', 'windows', 'remote'])('does not render for %s', (kind) => {
    const { container } = render(<AndroidScreenPower deviceId="a" kind={kind} />);
    expect(container).toBeEmptyDOMElement();
  });
  it.each<DeviceKind>(['android', 'emulator'])('uses one button that switches icon and action for %s', async (kind) => {
    render(<AndroidScreenPower deviceId="a" kind={kind} />);
    const off = screen.getByRole('button', { name: '关闭手机屏幕' });
    expect(off).toHaveTextContent('');
    expect(off).toHaveAttribute('title', '关闭手机屏幕，保持投屏');
    await act(async () => { fireEvent.click(off); await Promise.resolve(); });
    expect(power).toHaveBeenLastCalledWith('a', false);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '点亮手机屏幕' })); await Promise.resolve(); });
    expect(power).toHaveBeenLastCalledWith('a', true);
  });
  it('disables disconnected controls and reports errors', async () => {
    useSessionStore.setState({ ready: {} });
    render(<AndroidScreenPower deviceId="a" kind="android" />);
    expect(screen.getByRole('button', { name: '关闭手机屏幕' })).toBeDisabled();
    act(() => useSessionStore.setState({ ready: { a: true } }));
    power.mockRejectedValue(new Error('unsupported display'));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '关闭手机屏幕' })); await Promise.resolve(); });
    expect(useSessionStore.getState().error).toContain('unsupported display');
  });
});
