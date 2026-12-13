import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { PolicyContextMenu, type PolicyMenuAnchor } from '@/features/policy/PolicyContextMenu';
import type { PolicyMenuItem } from '@/features/policy/policy-context-menu';

const anchor: PolicyMenuAnchor = { screen: { x: 100, y: 100 }, title: '主循环' };

function item(overrides: Partial<PolicyMenuItem> & Pick<PolicyMenuItem, 'key' | 'label'>): PolicyMenuItem {
  return { ...overrides };
}

describe('策略右键菜单渲染', () => {
  it('渲染标题与各项；点可用项执行并关闭', async () => {
    const user = userEvent.setup();
    const copy = vi.fn();
    const onClose = vi.fn();
    render(
      <PolicyContextMenu
        anchor={anchor}
        onClose={onClose}
        items={[
          item({ key: 'copy', label: '复制', onSelect: copy }),
          item({ key: 'delete', label: '删除节点', danger: true, onSelect: vi.fn() }),
        ]}
      />,
    );

    expect(screen.getByText('主循环')).toBeInTheDocument();
    expect(screen.getByTestId('policy-menu-delete').className).toContain('text-failed');
    await user.click(screen.getByTestId('policy-menu-copy'));
    expect(copy).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('置灰项点击不执行，并带禁用语义与原因', async () => {
    const user = userEvent.setup();
    const select = vi.fn();
    render(
      <PolicyContextMenu
        anchor={anchor}
        onClose={vi.fn()}
        items={[item({ key: 'paste', label: '粘贴', disabled: true, hint: '剪贴板为空', onSelect: select })]}
      />,
    );
    const button = screen.getByTestId('policy-menu-paste');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '剪贴板为空');
    await user.click(button);
    expect(select).not.toHaveBeenCalled();
  });

  it('二级菜单：点一级展开，点二级执行并关闭', async () => {
    const user = userEvent.setup();
    const addChild = vi.fn();
    const onClose = vi.fn();
    render(
      <PolicyContextMenu
        anchor={anchor}
        onClose={onClose}
        items={[
          item({
            key: 'add',
            label: '添加子节点',
            submenu: [
              item({
                key: 'add-sequence',
                label: '顺序',
                onSelect: () => {
                  addChild('sequence');
                },
              }),
              item({
                key: 'add-retry',
                label: '重试',
                divider: true,
                onSelect: () => {
                  addChild('retry');
                },
              }),
            ],
          }),
        ]}
      />,
    );

    await user.click(screen.getByTestId('policy-menu-add'));
    expect(addChild).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('policy-menu-add-sequence'));
    expect(addChild).toHaveBeenCalledWith('sequence');
    expect(onClose).toHaveBeenCalled();
  });

  it('Esc 与点菜单外面都关闭', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <>
        <PolicyContextMenu anchor={anchor} onClose={onClose} items={[item({ key: 'copy', label: '复制' })]} />
        <button type="button">别处</button>
      </>,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(screen.getByText('别处'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
