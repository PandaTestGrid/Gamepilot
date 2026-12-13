import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { AndroidLaunchMenu } from './AndroidLaunchMenu';
import { useSessionStore } from '@/stores/session.store';
const { apps, start } = vi.hoisted(() => ({ apps: vi.fn(), start: vi.fn() }));
vi.mock('@/lib/rpc/android', () => ({ listAndroidApps: apps, startAndroidApp: start }));
beforeEach(() => {
  vi.resetAllMocks();
  apps.mockResolvedValue({ apps: [{ name: '设置', packageName: 'com.android.settings' }, { packageName: 'com.example.app' }] });
  start.mockResolvedValue({ ok: true });
  useSessionStore.setState({ ready: { a: true } });
});
it('loads only on expansion, filters Chinese labels and launches on current screen', async () => {
  const done = vi.fn();
  render(<AndroidLaunchMenu deviceId="a" menuOpen onStarted={done} />);
  expect(apps).not.toHaveBeenCalled();
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '启动应用' })); await Promise.resolve(); });
  expect(apps).toHaveBeenCalledWith('a');
  expect(screen.getByRole('menu', { name: '启动应用' })).toBeInTheDocument();
  expect(screen.getByRole('menuitem', { name: 'com.example.app' })).toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox', { name: '搜索应用' }), { target: { value: '设置' } });
  expect(screen.queryByRole('menuitem', { name: 'com.example.app' })).toBeNull();
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: /设置 · com.android.settings/ })); await Promise.resolve(); });
  expect(start).toHaveBeenCalledWith('a', 'com.android.settings');
  expect(done).toHaveBeenCalledOnce();
});
it('shows failures and permits reloading the submenu', async () => {
  apps.mockRejectedValueOnce(new Error('offline'));
  render(<AndroidLaunchMenu deviceId="a" menuOpen onStarted={vi.fn()} />);
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: '启动应用' })); await Promise.resolve(); });
  expect(screen.getByRole('alert')).toHaveTextContent('offline');
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重新加载' })); await Promise.resolve(); });
  expect(screen.getByRole('menuitem', { name: /设置 · com.android.settings/ })).toBeInTheDocument();
});
