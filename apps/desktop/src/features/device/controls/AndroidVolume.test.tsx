import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { AndroidVolume } from './AndroidVolume';
import { useSessionStore } from '@/stores/session.store';
const { key } = vi.hoisted(() => ({ key: vi.fn() }));
vi.mock('@/lib/rpc/devices', () => ({ deviceKey: key }));
beforeEach(() => {
  vi.resetAllMocks();
  key.mockResolvedValue({ ok: true });
  useSessionStore.setState({ ready: { a: true }, error: null });
});
it('adjusts volume on the target Android', async () => {
  render(<AndroidVolume deviceId="a" />);
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '增大音量' })); await Promise.resolve(); });
  expect(key).toHaveBeenLastCalledWith('a', 'volume_up');
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '减小音量' })); await Promise.resolve(); });
  expect(key).toHaveBeenLastCalledWith('a', 'volume_down');
});
it('disables disconnected actions and reports RPC failures', async () => {
  useSessionStore.setState({ ready: {} });
  render(<AndroidVolume deviceId="a" />);
  expect(screen.getByRole('menuitem', { name: '增大音量' })).toBeDisabled();
  act(() => useSessionStore.setState({ ready: { a: true } }));
  key.mockRejectedValue(new Error('failed'));
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '增大音量' })); await Promise.resolve(); });
  expect(useSessionStore.getState().error).toContain('failed');
});
