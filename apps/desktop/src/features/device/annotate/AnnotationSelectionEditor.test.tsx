import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { AnnotationFloatingEditor } from './AnnotationFloatingEditor';

it('恢复原浮动编辑器的改名、删除与完成操作', () => {
  const onRename = vi.fn(); const onDelete = vi.fn(); const onSelect = vi.fn();
  const selected = { id: 'a', label: 'app icon', rect: [0, 0, 0.2, 0.2] as const, color: '#fff', enabled: true, sample: false };
  render(<AnnotationFloatingEditor selected={selected} marks={[selected]} classes={['按钮']} onRename={onRename} onDelete={onDelete} onSelect={onSelect} />);
  expect(screen.getByRole('region', { name: '标注编辑器' })).toHaveClass('absolute');
  fireEvent.change(screen.getByRole('combobox', { name: '标注类别' }), { target: { value: '按钮' } });
  expect(onRename).toHaveBeenCalledWith('a', '按钮');
  fireEvent.click(screen.getByRole('button', { name: '删除标注' }));
  expect(onDelete).toHaveBeenCalledWith('a');
  fireEvent.click(screen.getByRole('button', { name: '完成' }));
  expect(onSelect).toHaveBeenCalledWith(null);
});
