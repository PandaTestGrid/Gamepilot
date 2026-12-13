import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { AndroidShowTouches } from './AndroidShowTouches';
import { useSessionStore } from '@/stores/session.store';
const { get, set } = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock('@/lib/rpc/android', () => ({ getAndroidShowTouches: get, setAndroidShowTouches: set }));
beforeEach(() => {
  vi.resetAllMocks();
  useSessionStore.setState({ ready: { a: true }, error: null });
  get.mockResolvedValue({ enabled: false });
  set.mockImplementation((_id: string, enabled: boolean) => Promise.resolve({ ok: true, enabled }));
});
it('reads actual setting on open and toggles a single menu checkbox', async () => {
  const { rerender } = render(<AndroidShowTouches deviceId="a" open={false} />);
  expect(get).not.toHaveBeenCalled();
  rerender(<AndroidShowTouches deviceId="a" open />);
  await act(async () => { await Promise.resolve(); });
  const item = screen.getByRole('menuitemcheckbox', { name: '显示触点' });
  expect(item).toHaveAttribute('aria-checked', 'false');
  await act(async () => { fireEvent.click(item); await Promise.resolve(); });
  expect(set).toHaveBeenLastCalledWith('a', true);
  expect(item).toHaveAttribute('aria-checked', 'true');
  await act(async () => { fireEvent.click(item); await Promise.resolve(); });
  expect(set).toHaveBeenLastCalledWith('a', false);
  expect(item).toHaveAttribute('aria-checked', 'false');
});
it('preserves setting on failure', async () => {
  set.mockRejectedValue(new Error('denied'));
  render(<AndroidShowTouches deviceId="a" open />);
  await act(async () => { await Promise.resolve(); });
  const item = screen.getByRole('menuitemcheckbox');
  await act(async () => { fireEvent.click(item); await Promise.resolve(); });
  expect(item).toHaveAttribute('aria-checked', 'false');
  expect(useSessionStore.getState().error).toContain('denied');
});
