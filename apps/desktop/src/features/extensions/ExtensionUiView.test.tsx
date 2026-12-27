import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ExtensionUiView } from './ExtensionUiView';

it('submits form values and button actions', () => {
  const onAction = vi.fn();
  render(
    <ExtensionUiView
      ui={{
        type: 'stack',
        children: [
          { type: 'button', label: '刷新', action: 'refresh', values: { a: 1 } },
          {
            type: 'form',
            action: 'save',
            fields: [
              { name: 'mode', label: '模式', kind: 'select', options: [{ label: '自动', value: 'auto' }] },
              { name: 'enabled', label: '启用', kind: 'checkbox', value: true },
            ],
          },
          { type: 'list', items: [{ text: '项', action: 'open', values: { id: 'x' } }] },
          { type: 'image', src: 'data:image/png;base64,AA==', alt: '图' },
        ],
      }}
      onAction={onAction}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: '刷新' }));
  expect(onAction).toHaveBeenLastCalledWith('refresh', { a: 1 });
  fireEvent.click(screen.getByRole('button', { name: '执行' }));
  expect(onAction).toHaveBeenLastCalledWith('open', { id: 'x' });
  fireEvent.click(screen.getByRole('button', { name: '提交' }));
  expect(onAction).toHaveBeenLastCalledWith('save', { mode: 'auto', enabled: true });
  expect(screen.getByAltText('图')).toBeInTheDocument();
});

it('用宿主控件渲染语义分组、主要操作和表单；旧按钮默认次要操作', () => {
  const onAction = vi.fn();
  const { rerender } = render(
    <ExtensionUiView ui={{ type: 'section', title: '画面状态', children: [
      { type: 'list', items: [{ text: '分辨率', detail: '1080 × 2400' }] },
      { type: 'button', label: '刷新画面', action: 'refresh', variant: 'primary' },
      { type: 'button', label: '清除记录', action: 'clear' },
      { type: 'form', action: 'save', fields: [{ kind: 'text', name: 'label', label: '名称', value: '设备 A' }] },
    ] }} onAction={onAction} />,
  );
  const section = screen.getByRole('region', { name: '画面状态' });
  expect(within(section).getByRole('listitem')).toHaveTextContent('1080 × 2400');
  expect(within(section).getByRole('button', { name: '刷新画面' })).toHaveClass('gp-button--primary');
  expect(within(section).getByRole('button', { name: '清除记录' })).toHaveClass('gp-button--outline');
  expect(within(section).getByRole('textbox', { name: '名称' })).toHaveClass('gp-input');
  fireEvent.click(within(section).getByRole('button', { name: '刷新画面' }));
  expect(onAction).toHaveBeenCalledWith('refresh', {});
  rerender(<ExtensionUiView ui={{ type: 'list', items: [] }} onAction={onAction} />);
  expect(screen.queryByRole('list')).toBeNull();
});
