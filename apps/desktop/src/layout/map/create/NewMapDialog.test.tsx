import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { NewMapDialog } from './NewMapDialog';

describe('NewMapDialog', () => {
  it('focuses the name, rejects whitespace and confirms trimmed names with Enter', async () => {
    const user = userEvent.setup();
    const confirm = vi.fn();
    render(<NewMapDialog defaultName="地图 2" onConfirm={confirm} onCancel={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: '地图名称' });
    expect(input).toHaveFocus();
    await user.clear(input);
    await user.type(input, '   ');
    expect(screen.getByRole('button', { name: '创建地图' })).toBeDisabled();
    await user.keyboard('{Enter}');
    expect(confirm).not.toHaveBeenCalled();
    await user.clear(input);
    await user.type(input, ' 新地图 {Enter}');
    expect(confirm).toHaveBeenCalledWith('新地图');
  });
  it('traps focus and cancels on Escape, restoring the opener', async () => {
    const user = userEvent.setup();
    const cancel = vi.fn();
    const opener = document.createElement('button');
    document.body.append(opener); opener.focus();
    const view = render(<NewMapDialog defaultName="地图 2" onConfirm={vi.fn()} onCancel={cancel} />);
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: '创建地图' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('textbox', { name: '地图名称' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(cancel).toHaveBeenCalledOnce();
    view.unmount();
    expect(opener).toHaveFocus();
    opener.remove();
  });
});
