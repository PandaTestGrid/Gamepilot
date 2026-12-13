import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { AndroidApkInstall } from './AndroidApkInstall';
import { useSessionStore } from '@/stores/session.store';
import { useDeviceStore } from '@/stores/device.store';
import { useToastStore } from '@/stores/toast.store';
const mocks = vi.hoisted(() => ({ install: vi.fn(), pick: vi.fn(), listen: vi.fn() }));
vi.mock('@/lib/rpc/android', () => ({ installAndroidApk: mocks.install }));
vi.mock('@/lib/window/native-dialog', () => ({ pickFileResult: mocks.pick }));
vi.mock('@tauri-apps/api/webview', () => ({ getCurrentWebview: () => ({ onDragDropEvent: mocks.listen }) }));
beforeEach(() => {
  vi.resetAllMocks();
  mocks.listen.mockResolvedValue(() => undefined);
  mocks.install.mockResolvedValue({ ok: true });
  mocks.pick.mockResolvedValue({ kind: 'picked', path: 'C:\\下载\\test.apk' });
  useSessionStore.setState({ ready: { a: true, b: true } });
  useToastStore.setState({ toasts: [] });
  useDeviceStore.setState({ devices: [{ id: 'b', uri: 'Android:///?serial=b', name: '手机B', kind: 'android', status: 'connected', resolution: null, fps: 0 }] });
});
it('only Android shows an install icon and selected APK targets current device', async () => {
  const view = render(<AndroidApkInstall deviceId="a" deviceName="手机A" kind="ios" />);
  expect(screen.queryByRole('button', { name: '安装 APK' })).toBeNull();
  view.rerender(<AndroidApkInstall deviceId="a" deviceName="手机A" kind="android" />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '安装 APK' })); await Promise.resolve(); });
  expect(mocks.install).toHaveBeenCalledWith('a', 'C:\\下载\\test.apk');
  expect(useToastStore.getState().toasts[0]?.message).toContain('手机A：APK 安装完成');
});
it('cancelled picker does not install and failures are visible', async () => {
  mocks.pick.mockResolvedValueOnce({ kind: 'cancelled' });
  render(<AndroidApkInstall deviceId="a" deviceName="手机A" kind="android" />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '安装 APK' })); await Promise.resolve(); });
  expect(mocks.install).not.toHaveBeenCalled();
  mocks.install.mockRejectedValue(new Error('INSTALL_FAILED_USER_RESTRICTED'));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '安装 APK' })); await Promise.resolve(); });
  expect(useToastStore.getState().toasts[0]?.message).toContain('INSTALL_FAILED_USER_RESTRICTED');
});
it('native drop uses the actual viewport under the pointer, never unrelated areas', async () => {
  render(<><AndroidApkInstall deviceId="a" deviceName="手机A" kind="android" /><div data-screen-device="b" data-testid="target" /></>);
  await act(async () => { await Promise.resolve(); });
  const listener = mocks.listen.mock.calls[0]![0] as (event: { payload: unknown }) => void;
  const elementAtPoint = vi.fn((): Element | null => screen.getByTestId<HTMLElement>('target'));
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: elementAtPoint });
  await act(async () => { listener({ payload: { type: 'drop', paths: ['C:\\test.apk'], position: { x: 100, y: 100 } } }); await Promise.resolve(); });
  expect(mocks.install).toHaveBeenCalledWith('b', 'C:\\test.apk');
  mocks.install.mockClear();
  elementAtPoint.mockReturnValue(document.body);
  listener({ payload: { type: 'drop', paths: ['C:\\test.apk'], position: { x: 100, y: 100 } } });
  expect(mocks.install).not.toHaveBeenCalled();
});
