import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ScreenCaptureActions } from './ScreenCaptureActions';
import { useToastStore } from '@/stores/toast.store';

const api = vi.hoisted(() => ({
  recordingScreenshot: vi.fn(),
  screenRecordStart: vi.fn(),
  screenRecordStop: vi.fn(),
  screenRecordStatus: vi.fn(),
  saveImagePath: vi.fn(),
  saveScreenRecordingPath: vi.fn(),
  revealPath: vi.fn(),
}));

vi.mock('@/lib/rpc', () => ({
  recordingScreenshot: api.recordingScreenshot,
  screenRecordStart: api.screenRecordStart,
  screenRecordStop: api.screenRecordStop,
  screenRecordStatus: api.screenRecordStatus,
}));
vi.mock('@/lib/window/native-save-dialog', () => ({
  saveImagePath: api.saveImagePath,
  saveScreenRecordingPath: api.saveScreenRecordingPath,
}));
vi.mock('@/lib/window/native-export', () => ({ revealPath: api.revealPath }));

beforeEach(() => {
  vi.clearAllMocks();
  useToastStore.setState({ toasts: [] });
  api.screenRecordStatus.mockResolvedValue({
    active: false,
    path: null,
    fps: 15,
    frames: 0,
    elapsedMs: 0,
    error: null,
  });
  api.revealPath.mockResolvedValue(true);
});

function renderActions(overrides: Partial<{
  connected: boolean;
  hasFrame: boolean;
}> = {}) {
  return render(
    <ScreenCaptureActions
      deviceId="dev-1"
      deviceName="测试手机"
      connected={overrides.connected ?? true}
      hasFrame={overrides.hasFrame ?? true}
      viewportTools={false}
    />,
  );
}

describe('画面栏截图与录制', () => {
  it('截图选择 PNG 路径后保存，并提供打开所在位置', async () => {
    const user = userEvent.setup();
    api.saveImagePath.mockResolvedValue({ kind: 'picked', path: 'C:\\shots\\a.png' });
    api.recordingScreenshot.mockResolvedValue({
      path: 'C:\\shots\\a.png',
      width: 1280,
      height: 720,
      bytes: 2048,
    });
    renderActions();

    await user.click(screen.getByRole('button', { name: '截图' }));
    await waitFor(() =>
      expect(api.recordingScreenshot).toHaveBeenCalledWith('dev-1', 'C:\\shots\\a.png'),
    );
    expect(api.saveImagePath.mock.calls[0]?.[0]).toMatch(/^screenshot-\d{8}-\d{6}$/);
    expect(api.saveImagePath.mock.calls[0]?.[1]).toBe('png');
    const toast = useToastStore.getState().toasts.at(-1);
    expect(toast?.message).toContain('截图已保存');
    expect(toast?.tone).toBe('success');
    toast?.actions?.[0]?.onClick();
    expect(api.revealPath).toHaveBeenCalledWith('C:\\shots\\a.png');
  });

  it('取消保存对话框时不调用引擎，截图失败时给出错误提示', async () => {
    const user = userEvent.setup();
    api.saveImagePath.mockResolvedValueOnce({ kind: 'cancelled' });
    renderActions();
    await user.click(screen.getByRole('button', { name: '截图' }));
    expect(api.recordingScreenshot).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts).toHaveLength(0);

    api.saveImagePath.mockResolvedValueOnce({ kind: 'picked', path: 'C:\\shots\\b.png' });
    api.recordingScreenshot.mockRejectedValueOnce(new Error('没有画面'));
    await user.click(screen.getByRole('button', { name: '截图' }));
    await waitFor(() =>
      expect(useToastStore.getState().toasts.at(-1)?.message).toContain('截图失败：没有画面'),
    );
  });

  it('录制开始后切换为停止，停止后保存 MP4 并提供打开所在位置', async () => {
    const user = userEvent.setup();
    api.saveScreenRecordingPath.mockResolvedValue({ kind: 'picked', path: 'C:\\videos\\r.mp4' });
    api.screenRecordStart.mockResolvedValue({
      active: true,
      path: 'C:\\videos\\r.mp4',
      fps: 15,
      frames: 0,
      elapsedMs: 0,
      error: null,
    });
    api.screenRecordStop.mockResolvedValue({
      active: false,
      path: 'C:\\videos\\r.mp4',
      fps: 15,
      frames: 30,
      elapsedMs: 2500,
      durationMs: 2500,
      error: null,
    });
    renderActions();

    await user.click(screen.getByRole('button', { name: '录制' }));
    await waitFor(() =>
      expect(api.screenRecordStart).toHaveBeenCalledWith('dev-1', 'C:\\videos\\r.mp4', 15),
    );
    expect(api.saveScreenRecordingPath.mock.calls[0]?.[0]).toMatch(/^recording-\d{8}-\d{6}$/);
    const stop = screen.getByRole('button', { name: '停止录制' });
    expect(stop).toHaveAttribute('aria-pressed', 'true');
    expect(stop).toHaveTextContent('停止录制 0:00');

    await user.click(stop);
    await waitFor(() => expect(api.screenRecordStop).toHaveBeenCalledWith('dev-1'));
    expect(screen.getByRole('button', { name: '录制' })).toHaveAttribute('aria-pressed', 'false');
    const toast = useToastStore.getState().toasts.at(-1);
    expect(toast?.message).toContain('录屏已保存（0:02）');
    toast?.actions?.[0]?.onClick();
    expect(api.revealPath).toHaveBeenCalledWith('C:\\videos\\r.mp4');
  });

  it('重新挂载时恢复引擎里仍在进行的录制', async () => {
    api.screenRecordStatus.mockResolvedValue({
      active: true,
      path: 'C:\\videos\\old.mp4',
      fps: 15,
      frames: 80,
      elapsedMs: 5200,
      error: null,
    });
    renderActions();
    const stop = await screen.findByRole('button', { name: '停止录制' });
    expect(stop).toHaveAttribute('aria-pressed', 'true');
  });

  it('没有设备或首帧时禁用两个按钮', () => {
    const first = renderActions({ connected: false });
    expect(screen.getByRole('button', { name: '录制' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '截图' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '截图' })).toHaveAttribute(
      'title',
      expect.stringContaining('设备未连接'),
    );
    first.unmount();

    renderActions({ connected: true, hasFrame: false });
    expect(screen.getByRole('button', { name: '录制' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '截图' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '截图' })).toHaveAttribute(
      'title',
      expect.stringContaining('还没有画面'),
    );
  });
});
