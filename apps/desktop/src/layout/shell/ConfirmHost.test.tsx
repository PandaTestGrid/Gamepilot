import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';

import { ConfirmHost } from '@/layout/shell/ConfirmHost';
import { confirmAction, dismissAllConfirmations } from '@/stores/confirm.store';

afterEach(() => {
  dismissAllConfirmations();
});

describe('ConfirmHost', () => {
  it('显示确认内容与倒计时，点取消返回 false', async () => {
    const pending = confirmAction({
      title: '确认 AI 操作',
      message: 'AI 想覆盖当前工作流',
      confirmLabel: '允许',
      cancelLabel: '拒绝',
    });
    render(<ConfirmHost />);

    expect(screen.getByRole('alertdialog', { name: '确认 AI 操作' })).toBeInTheDocument();
    expect(screen.getByText('AI 想覆盖当前工作流')).toBeInTheDocument();
    expect(screen.getByText(/秒后自动取消/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '拒绝' }));

    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).toBeNull());
    await expect(pending).resolves.toBe(false);
  });
});
