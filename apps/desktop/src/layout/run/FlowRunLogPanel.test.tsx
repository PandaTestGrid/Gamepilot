/**
 * 工作流画布正下方的内嵌运行日志：开始运行自动展开，结束收起，可手动开关。
 */
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { FlowRunLogPanel } from '@/layout/run/FlowRunLogPanel';
import { useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';

vi.mock('@/features/graph/flow/FlowStepConsole', () => ({
  FlowStepConsole: () => <div data-testid="run-console" />,
}));

beforeEach(() => {
  useDeviceStore.setState({ activeId: 'dev-1' });
  useSessionStore.setState({ running: {} });
});

describe('流程图下方内嵌运行日志', () => {
  it('停靠模式始终展示控制台，使用容器高度且不重复折叠标题', () => {
    render(<FlowRunLogPanel docked />);
    expect(screen.getByTestId('run-console')).toBeInTheDocument();
    expect(screen.queryByTestId('flow-run-log-toggle')).toBeNull();
    expect(screen.queryByTestId('flow-run-log-close')).toBeNull();
    expect(screen.getByTestId('flow-run-log')).toHaveClass('h-full');
    expect(screen.getByTestId('flow-run-log')).not.toHaveClass('h-44');
    act(() => useSessionStore.setState({ running: { 'dev-1': true } }));
    act(() => useSessionStore.setState({ running: {} }));
    expect(screen.getByTestId('run-console')).toBeInTheDocument();
  });

  it('切回内嵌模式保留同次运行的手动收起状态', async () => {
    const user = userEvent.setup();
    useSessionStore.setState({ running: { 'dev-1': true } });
    const { rerender } = render(<FlowRunLogPanel />);
    await user.click(screen.getByTestId('flow-run-log-close'));
    rerender(<FlowRunLogPanel docked />);
    expect(screen.getByTestId('run-console')).toBeInTheDocument();
    rerender(<FlowRunLogPanel />);
    expect(screen.queryByTestId('run-console')).toBeNull();
    act(() => useSessionStore.setState({ running: {} }));
    act(() => useSessionStore.setState({ running: { 'dev-1': true } }));
    expect(screen.getByTestId('run-console')).toBeInTheDocument();
  });

  it('没在运行：默认收起；点「运行日志」可以手动展开', async () => {
    const user = userEvent.setup();
    render(<FlowRunLogPanel />);

    expect(screen.queryByTestId('run-console')).toBeNull();
    await user.click(screen.getByTestId('flow-run-log-toggle'));
    expect(screen.getByTestId('run-console')).toBeInTheDocument();
  });

  it('开始运行自动展开；运行结束自动收起', () => {
    render(<FlowRunLogPanel />);
    act(() => useSessionStore.setState({ running: { 'dev-1': true } }));
    expect(screen.getByTestId('run-console')).toBeInTheDocument();

    act(() => useSessionStore.setState({ running: { 'dev-1': false } }));
    expect(screen.queryByTestId('run-console')).toBeNull();
  });

  it('运行中手动收起；下一次运行会重新展开', () => {
    const { rerender } = render(<FlowRunLogPanel />);
    act(() => useSessionStore.setState({ running: { 'dev-1': true } }));
    expect(screen.getByTestId('run-console')).toBeInTheDocument();

    act(() => screen.getByTestId('flow-run-log-close').click());
    expect(screen.queryByTestId('run-console')).toBeNull();

    act(() => useSessionStore.setState({ running: {} }));
    act(() => useSessionStore.setState({ running: { 'dev-1': true } }));
    rerender(<FlowRunLogPanel />);
    expect(screen.getByTestId('run-console')).toBeInTheDocument();
  });
});
