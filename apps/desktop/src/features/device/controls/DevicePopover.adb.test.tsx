import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

import { DevicePopover } from './DevicePopover';
import { restartAdb } from '@/lib/rpc';
import { useDeviceStore } from '@/stores/device.store';
import { useUiStore } from '@/stores/ui.store';
import { useToastStore } from '@/stores/toast.store';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@/lib/rpc', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(), restartAdb: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(restartAdb).mockReset();
  useDeviceStore.setState({ devices: [], activeId: '', scan: vi.fn(() => Promise.resolve()), scanErrors: [], scanError: null });
  useUiStore.setState({ devicePopoverOpen: true, deviceTab: 'all' });
  useToastStore.setState({ toasts: [] });
});

it('高级刷新会扫描；重启需确认，成功后刷新', async () => {
  const user = userEvent.setup();
  vi.mocked(restartAdb).mockResolvedValue({ adbPath: 'bundled/adb.exe', disconnectedDeviceIds: [] });
  render(<DevicePopover />);
  vi.mocked(useDeviceStore.getState().scan).mockClear();
  await user.click(screen.getByRole('button', { name: '高级' }));
  expect(screen.getByRole('button', { name: '手动输入 URI…' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: '刷新设备列表' }));
  expect(useDeviceStore.getState().scan).toHaveBeenCalledOnce();
  await user.click(screen.getByRole('button', { name: '高级' }));
  await user.click(screen.getByRole('button', { name: /重启 ADB/ }));
  expect(restartAdb).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: '确认重启' }));
  expect(restartAdb).toHaveBeenCalledOnce();
  expect(useDeviceStore.getState().scan).toHaveBeenCalledWith(true);
  expect(useToastStore.getState().toasts.at(-1)?.message).toBe('ADB 已重启');
});

it('取消不执行；失败显示原因且允许重试', async () => {
  const user = userEvent.setup();
  vi.mocked(restartAdb).mockRejectedValue(new Error('start-server 超时'));
  render(<DevicePopover />);
  await user.click(screen.getByRole('button', { name: '高级' }));
  await user.click(screen.getByRole('button', { name: /重启 ADB/ }));
  await user.click(screen.getByRole('button', { name: '取消' }));
  expect(restartAdb).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: /重启 ADB/ }));
  await user.click(screen.getByRole('button', { name: '确认重启' }));
  expect(useToastStore.getState().toasts.at(-1)?.message).toContain('start-server 超时');
  expect(screen.getByRole('button', { name: /重启 ADB/ })).toBeEnabled();
});

it('重启进行中禁用重复请求', async () => {
  const user = userEvent.setup();
  vi.mocked(restartAdb).mockImplementation(() => new Promise(() => undefined));
  render(<DevicePopover />);
  await user.click(screen.getByRole('button', { name: '高级' }));
  await user.click(screen.getByRole('button', { name: /重启 ADB/ }));
  await user.click(screen.getByRole('button', { name: '确认重启' }));
  const pending = screen.getByRole('button', { name: '正在重启 ADB…' });
  expect(pending).toBeDisabled();
  await user.click(pending);
  expect(restartAdb).toHaveBeenCalledOnce();
});
