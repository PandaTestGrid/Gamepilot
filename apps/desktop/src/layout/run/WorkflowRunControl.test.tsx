/**
 * 顶部工具条的运行控制：**所有类型共用同一套 ▶ / ■**。
 *
 * 面板负责注册执行适配器（怎么启动、什么原因不能启动），这里只验证按钮行为与提示；
 * 注册/注销由 `useWorkflowExecution` 在面板挂载/卸载时完成。
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkflowRunControl } from '@/layout/run/WorkflowRunControl';
import { useWorkflowExecution } from '@/layout/run/useWorkflowExecution';
import { type WorkflowExecution, useExecutionStore } from '@/stores/execution.store';

function execution(overrides: Partial<WorkflowExecution> = {}): WorkflowExecution {
  return {
    label: '策略',
    running: false,
    pending: false,
    deviceName: 'MuMu',
    startBlockedReason: null,
    stopBlockedReason: null,
    start: () => undefined,
    stop: () => undefined,
    ...overrides,
  };
}

describe('顶部工具条运行控制（统一执行样式）', () => {
  beforeEach(() => {
    useExecutionStore.setState({ executions: {} });
  });

  it('面板还没注册执行适配器时不画按钮（不出现一个点了没用的运行）', () => {
    render(<WorkflowRunControl kind="policy" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('运行中显示停止按钮，点击走 stop；提示带设备名', () => {
    const stop = vi.fn();
    useExecutionStore.getState().setExecution('policy', execution({ running: true, stop }));

    render(<WorkflowRunControl kind="policy" />);
    const button = screen.getByRole('button', { name: '停止策略' });

    expect(button).toHaveAttribute('title', '停止策略（MuMu）');
    fireEvent.click(button);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('不能用时置灰，原因写进 tooltip（不额外堆一行说明）', () => {
    const start = vi.fn();
    useExecutionStore
      .getState()
      .setExecution('jev', execution({ label: 'Jev', startBlockedReason: '未连接设备', start }));

    render(<WorkflowRunControl kind="jev" />);
    const button = screen.getByRole('button', { name: '运行Jev' });

    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '未连接设备');
    fireEvent.click(button);
    expect(start).not.toHaveBeenCalled();
  });

  it('面板挂载时注册、卸载时注销（类型之间不会串用上一个的执行逻辑）', () => {
    function Probe(): null {
      useWorkflowExecution('policy', execution({ label: '策略' }));
      return null;
    }

    const { unmount } = render(<Probe />);
    expect(useExecutionStore.getState().executions.policy?.label).toBe('策略');
    unmount();
    expect(useExecutionStore.getState().executions.policy).toBeUndefined();
  });
});
