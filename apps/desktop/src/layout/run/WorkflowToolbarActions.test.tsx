/**
 * 顶部工具条里的文档级动作按钮（例如策略的「自动排列」）：
 * 和流程工具条同一套图标按钮，面板里不再有独立动作行。
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkflowToolbarActions } from '@/layout/run/WorkflowToolbarActions';
import { useExecutionStore, type WorkflowToolbarAction } from '@/stores/execution.store';

function action(overrides: Partial<WorkflowToolbarAction> = {}): WorkflowToolbarAction {
  return {
    id: 'auto-layout',
    title: '自动排列（按树形重新摆节点）',
    icon: 'auto-layout',
    disabledReason: null,
    run: () => undefined,
    ...overrides,
  };
}

describe('顶部工具条文档动作（统一工具条）', () => {
  beforeEach(() => {
    useExecutionStore.setState({ executions: {}, toolbarActions: {} });
  });

  it('面板没注册动作时不画按钮', () => {
    render(<WorkflowToolbarActions kind="policy" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('注册后画图标按钮，点击执行动作', () => {
    const run = vi.fn();
    useExecutionStore.getState().setToolbarActions('policy', [action({ run })]);

    render(<WorkflowToolbarActions kind="policy" />);
    const button = screen.getByRole('button', { name: '自动排列（按树形重新摆节点）' });

    expect(button).toHaveAttribute('title', '自动排列（按树形重新摆节点）');
    fireEvent.click(button);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('不可用时置灰，原因进 tooltip', () => {
    useExecutionStore
      .getState()
      .setToolbarActions('policy', [action({ disabledReason: '运行中不能改布局' })]);

    render(<WorkflowToolbarActions kind="policy" />);
    const button = screen.getByRole('button', { name: '自动排列（按树形重新摆节点）' });

    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '运行中不能改布局');
  });
});
