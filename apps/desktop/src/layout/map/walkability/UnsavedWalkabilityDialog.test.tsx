import { render, screen, fireEvent, within } from '@testing-library/react';
import { it, expect, vi } from 'vitest';
import { UnsavedWalkabilityDialog } from './UnsavedWalkabilityDialog';

it('offers save discard and cancel without native dialogs', () => {
  const save = vi.fn(), discard = vi.fn(), cancel = vi.fn();
  render(<UnsavedWalkabilityDialog busy={false} error="" onSave={save} onDiscard={discard} onCancel={cancel} />);
  fireEvent.click(screen.getByRole('button', { name: '保存并继续' }));
  expect(save).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: '不保存，继续' }));
  expect(discard).toHaveBeenCalledOnce();
  fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
  expect(cancel).toHaveBeenCalledOnce();
});
it('locks actions while saving and displays errors', () => {
  const cancel = vi.fn();
  render(<UnsavedWalkabilityDialog busy error="保存失败" onSave={vi.fn()} onDiscard={vi.fn()} onCancel={cancel} />);
  expect(screen.getByRole('alert')).toHaveTextContent('保存失败');
  screen.getAllByRole('button').forEach(button => expect(button).toBeDisabled());
  fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
  expect(cancel).not.toHaveBeenCalled();
});
it('keeps finish confirmation in a bounded panel separate from the full backdrop', () => {
  const previous = document.createElement('button');
  document.body.appendChild(previous); previous.focus();
  const view = render(<UnsavedWalkabilityDialog finish busy={false} error="" onSave={vi.fn()} onDiscard={vi.fn()} onCancel={vi.fn()} />);
  const dialog = screen.getByRole('alertdialog', { name: '通行区域尚未保存' });
  expect(dialog).toHaveClass('w-96', 'max-w-full', 'bg-panel', 'flex-col');
  expect(dialog).not.toHaveClass('absolute', 'inset-0');
  expect(dialog.parentElement).toHaveClass('absolute', 'inset-0', 'items-center', 'justify-center');
  const cancel = within(dialog).getByRole('button', { name: '继续编辑' });
  const save = within(dialog).getByRole('button', { name: '保存并完成' });
  expect(cancel).toHaveFocus();
  fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
  expect(save).toHaveFocus();
  fireEvent.keyDown(save, { key: 'Tab' });
  expect(cancel).toHaveFocus();
  expect(within(dialog).getByRole('button', { name: '放弃修改' })).toBeEnabled();
  view.unmount();
  expect(previous).toHaveFocus(); previous.remove();
});
