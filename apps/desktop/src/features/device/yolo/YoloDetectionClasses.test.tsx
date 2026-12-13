import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { YoloDetectionClasses } from './YoloDetectionClasses';

it('supports simultaneous classes from a 110-class model and preserves hidden selections', () => {
  const classes = ['按钮', '血条', ...Array.from({ length: 108 }, (_, i) => `class-${i}`)];
  const changed = vi.fn();
  function Harness() {
    const [selected, setSelected] = useState<readonly string[]>(classes);
    return <YoloDetectionClasses classes={classes} selected={selected} onChange={(value) => { changed(value); setSelected(value); }} />;
  }
  render(<Harness />);
  expect(screen.getAllByRole('checkbox')).toHaveLength(110);
  expect(screen.getByText('已选 110 / 110')).toBeInTheDocument();
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '按钮' } });
  expect(screen.getAllByRole('checkbox')).toHaveLength(1);
  fireEvent.click(screen.getByRole('checkbox', { name: '按钮' }));
  expect(changed.mock.lastCall![0]).toHaveLength(109);
  expect(changed.mock.lastCall![0]).toContain('血条');
  expect(changed.mock.lastCall![0]).not.toContain('按钮');
  expect(screen.getByText('已选 109 / 110')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '全不选' }));
  expect(changed).toHaveBeenLastCalledWith([]);
  expect(screen.getByText('已选 0 / 110')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '全选' }));
  expect(changed).toHaveBeenLastCalledWith(classes);
});

it('searches case insensitively and keeps the checkbox list bounded', () => {
  render(<YoloDetectionClasses classes={['Boss', '按钮']} selected={['Boss', '按钮']} onChange={vi.fn()} />);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'BOSS' } });
  expect(screen.getByRole('checkbox', { name: 'Boss' })).toBeChecked();
  expect(screen.queryByRole('checkbox', { name: '按钮' })).not.toBeInTheDocument();
  expect(screen.getByRole('list')).toHaveClass('max-h-48', 'overflow-y-auto');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'missing' } });
  expect(screen.getByRole('status')).toHaveTextContent('无匹配类别');
});

it('treats explicit empty selection as none, and disables mutation while the model changes', () => {
  const changed = vi.fn();
  render(<YoloDetectionClasses classes={['按钮', '血条']} selected={[]} onChange={changed} disabled />);
  const group = screen.getByRole('group', { name: '模型类别' });
  for (const checkbox of within(group).getAllByRole('checkbox')) {
    expect(checkbox).not.toBeChecked();
    expect(checkbox).toBeDisabled();
  }
  expect(screen.getByRole('button', { name: '全选' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '全不选' })).toBeDisabled();
  expect(changed).not.toHaveBeenCalled();
});
