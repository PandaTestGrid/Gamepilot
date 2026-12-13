import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { confirmAction } from './ConfirmAction';

async function open() {
  let result!: Promise<boolean>;
  await act(async () => { result = confirmAction({ message: '切换任务将丢弃修改。' }); await Promise.resolve(); });
  return { result, dialog: screen.getByRole('alertdialog') };
}

describe('confirmAction', () => {
  it('defaults to cancel, traps focus, supports Escape and restores focus and inert state', async () => {
    const trigger = document.createElement('button');
    document.body.append(trigger);
    trigger.inert = false;
    trigger.focus();
    const native = vi.spyOn(window, 'confirm');
    const { result, dialog } = await open();
    const cancel = within(dialog).getByRole('button', { name: '取消' });
    expect(cancel).toHaveFocus();
    expect(trigger.inert).toBe(true);
    fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
    expect(within(dialog).getByRole('button', { name: '放弃修改并继续' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(cancel, { key: 'Escape' });
    expect(await result).toBe(false);
    expect(trigger).toHaveFocus();
    expect(trigger.inert).toBe(false);
    expect(native).not.toHaveBeenCalled();
    native.mockRestore();
    trigger.remove();
  });

  it('does not replace a pending decision and proceeds only on explicit confirmation', async () => {
    const { result, dialog } = await open();
    expect(await confirmAction({ message: 'another action' })).toBe(false);
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: '放弃修改并继续' }));
    expect(await result).toBe(true);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });
});
