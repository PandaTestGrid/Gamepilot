import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { MarkClassField } from './MarkClassField';

describe('标注行类别', () => {
  it('默认是文字，点击选中；点编辑才出输入框，回车保存', () => {
    const onSelect = vi.fn();
    const onCommit = vi.fn();
    render(<MarkClassField id="m1" index={0} label="目标" onSelect={onSelect} onCommit={onCommit} />);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '选中标注 1' }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '编辑示例 1 类别' }));
    const input = screen.getByRole('textbox', { name: '示例 1 类别' });
    fireEvent.change(input, { target: { value: ' 敌人 ' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith('敌人');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('Esc 取消编辑不改类别', () => {
    const onCommit = vi.fn();
    render(<MarkClassField id="m1" index={0} label="目标" onCommit={onCommit} />);
    fireEvent.click(screen.getByRole('button', { name: '编辑示例 1 类别' }));
    const input = screen.getByRole('textbox', { name: '示例 1 类别' });
    fireEvent.change(input, { target: { value: '敌人' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.getByText('目标')).toBeInTheDocument();
  });
});
