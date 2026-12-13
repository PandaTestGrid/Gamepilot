import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { NormRect } from '@/types';
import { TargetExclusionControls } from './TargetExclusionControls';

it('toggles editing and omits empty lists and clear actions', () => {
  const toggle = vi.fn();
  const props = { regions: [], editing: false, onToggle: toggle, onRemove: vi.fn(), onClear: vi.fn() };
  const { rerender } = render(<TargetExclusionControls {...props} />);
  const select = screen.getByRole('button', { name: '框选屏蔽区域' });
  expect(select.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  fireEvent.click(select);
  expect(toggle).toHaveBeenCalledOnce();
  expect(screen.queryByRole('list')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '清空屏蔽区域' })).not.toBeInTheDocument();
  rerender(<TargetExclusionControls {...props} editing />);
  expect(screen.getByRole('button', { name: '完成屏蔽' })).toHaveAttribute('aria-pressed', 'true');
});

it('labels regions and dispatches indexed removal and clear callbacks', () => {
  const remove = vi.fn(), clear = vi.fn();
  render(<TargetExclusionControls regions={[[0, 0, .1, .1], [.5, .5, .2, .2]]} editing={false} onToggle={vi.fn()} onRemove={remove} onClear={clear} />);
  expect(screen.getByText('屏蔽 1')).toBeInTheDocument();
  expect(screen.getByText('屏蔽 2')).toBeInTheDocument();
  const removeButton = screen.getByRole('button', { name: '删除屏蔽区域2' });
  expect(removeButton).toHaveAttribute('title', '删除屏蔽区域2');
  expect(removeButton.textContent).toBe('');
  expect(removeButton.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  fireEvent.click(removeButton);
  expect(remove).toHaveBeenCalledWith(1);
  const clearButton = screen.getByRole('button', { name: '清空屏蔽区域' });
  expect(clearButton).toHaveAttribute('title', '清空屏蔽区域');
  expect(clearButton.textContent).toBe('');
  expect(clearButton.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  fireEvent.click(clearButton);
  expect(clear).toHaveBeenCalledOnce();
});

it('disables adding at 32 while allowing finishing, and honors disabled for all actions', () => {
  const props = { regions: Array.from({ length: 32 }, (): NormRect => [0, 0, .1, .1]), editing: false, onToggle: vi.fn(), onRemove: vi.fn(), onClear: vi.fn() };
  const { rerender } = render(<TargetExclusionControls {...props} />);
  expect(screen.getByRole('button', { name: '框选屏蔽区域' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '清空屏蔽区域' })).toBeEnabled();
  rerender(<TargetExclusionControls {...props} editing />);
  expect(screen.getByRole('button', { name: '完成屏蔽' })).toBeEnabled();
  rerender(<TargetExclusionControls {...props} disabled />);
  screen.getAllByRole('button').forEach(button => { expect(button).toBeDisabled(); fireEvent.click(button); });
  expect(props.onToggle).not.toHaveBeenCalled();
  expect(props.onRemove).not.toHaveBeenCalled();
  expect(props.onClear).not.toHaveBeenCalled();
});
