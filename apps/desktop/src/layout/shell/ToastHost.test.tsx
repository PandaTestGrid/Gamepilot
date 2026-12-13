/**
 * 右下角 toast：引擎/业务错误弹出来，可关闭；旧进程错误带「重启引擎」。
 * 成功反馈（导出路径）用同一出口，只是换成成功语义与描边色。
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ToastHost } from '@/layout/shell/ToastHost';
import { useDeviceStore } from '@/stores/device.store';
import { useEngineStore } from '@/stores/engine.store';
import { useSessionStore } from '@/stores/session.store';
import { useToastStore } from '@/stores/toast.store';

beforeEach(() => {
  useToastStore.setState({ toasts: [] });
  useEngineStore.setState({ status: 'ready', info: 'engine test', missingMethods: [] });
  useSessionStore.setState({ error: null });
  useDeviceStore.setState({ scanError: null });
});

describe('右下角 toast', () => {
  it('引擎启动失败时弹一条，可手动关闭', async () => {
    useEngineStore.setState({ status: 'error', info: '引擎启动失败：缺少依赖 pillow' });
    render(<ToastHost />);

    expect(await screen.findByTestId('toast-error')).toHaveTextContent('引擎启动失败：缺少依赖 pillow');

    fireEvent.click(screen.getByRole('button', { name: '关闭提示' }));
    expect(screen.queryByTestId('toast-error')).toBeNull();
  });

  it('引擎旧进程：给「重启引擎」动作', async () => {
    const restart = vi.fn(() => Promise.resolve());
    useEngineStore.setState({ missingMethods: ['workflow.create'], restart });
    render(<ToastHost />);

    expect(await screen.findByTestId('toast-error')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重启引擎' }));
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('清除错误只删除该来源提示，保留手动成功提示', () => {
    useSessionStore.setState({ error: '旧设备未连接' });
    useToastStore.getState().push('已导出', [], 'success');
    render(<ToastHost />);
    expect(screen.getByText('旧设备未连接')).toBeInTheDocument();
    act(() => useSessionStore.setState({ error: null }));
    expect(screen.queryByText('旧设备未连接')).not.toBeInTheDocument();
    expect(screen.getByText('已导出')).toBeInTheDocument();
  });

  it('错误来源切换移除旧提示，仅显示新错误并保留手动提示', () => {
    useSessionStore.setState({ error: '旧设备未连接' });
    useDeviceStore.setState({ scanError: '扫描失败' });
    useToastStore.getState().push('已保存', [], 'success');
    render(<ToastHost />);
    act(() => useSessionStore.setState({ error: null }));
    expect(screen.queryByText('旧设备未连接')).not.toBeInTheDocument();
    expect(screen.getByText('扫描失败')).toBeInTheDocument();
    expect(screen.getByText('已保存')).toBeInTheDocument();
    act(() => useDeviceStore.setState({ scanError: null }));
    expect(screen.queryByText('扫描失败')).not.toBeInTheDocument();
    expect(screen.getByText('已保存')).toBeInTheDocument();
  });

  it('卸载仅清理自动错误提示，不删除手动提示', () => {
    useSessionStore.setState({ error: '连接失败' });
    const manualId = useToastStore.getState().push('手动操作完成', [], 'success');
    const view = render(<ToastHost />);
    view.unmount();
    expect(useToastStore.getState().toasts.map((toast) => toast.id)).toEqual([manualId]);
  });

  it('没错误时不渲染', () => {
    render(<ToastHost />);
    expect(screen.queryByTestId('toast-error')).toBeNull();
  });

  it('导出成功后弹成功 toast：显示路径，「打开所在文件夹」可点且点后关闭', async () => {
    const openFolder = vi.fn();
    useToastStore
      .getState()
      .push('已导出到 D:\\a.json', [{ label: '打开所在文件夹', onClick: openFolder }], 'success');
    render(<ToastHost />);

    const toast = await screen.findByTestId('toast-success');
    expect(toast).toHaveTextContent('已导出到 D:\\a.json');
    expect(toast).toHaveAttribute('role', 'status');
    // 成功态不抢 error 的 testid / 语义
    expect(screen.queryByTestId('toast-error')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '打开所在文件夹' }));
    expect(openFolder).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('toast-success')).toBeNull();
  });

  it('再导出一次仍然能弹同一条成功提示（成功回执不去重；错误仍然去重）', () => {
    useToastStore.getState().push('已导出到 D:\\a.json', [], 'success');
    useToastStore.getState().push('已导出到 D:\\a.json', [], 'success');
    expect(useToastStore.getState().toasts).toHaveLength(2);

    useToastStore.getState().push('引擎启动失败');
    useToastStore.getState().push('引擎启动失败');
    expect(useToastStore.getState().toasts.filter((toast) => toast.tone === 'error')).toHaveLength(1);
  });
});
