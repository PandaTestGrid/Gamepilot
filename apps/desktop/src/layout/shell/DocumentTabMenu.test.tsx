import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PanelTab, PanelTabList } from './PanelTabBar';

afterEach(cleanup);
function setup() {
  const close = [vi.fn(), vi.fn(), vi.fn()];
  const select = vi.fn();
  render(<PanelTabList>{['工作流', '训练集', 'AI 识别'].map((label, index) => <PanelTab key={label} active={index === 0} label={label} closeTitle={`关闭${label}`} onSelect={select} onClose={close[index]!} />)}</PanelTabList>);
  return { close, select };
}
it('opens on the requested document without switching it, closes only tabs to its right', () => {
  const { close, select } = setup();
  fireEvent.contextMenu(screen.getAllByRole('tab')[1]!, { clientX: 50, clientY: 40 });
  expect(screen.getByRole('menu', { name: '标签操作' }).parentElement).toBe(document.body);
  expect(select).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('menuitem', { name: '关闭右侧标签' }));
  expect(close[0]).not.toHaveBeenCalled(); expect(close[1]).not.toHaveBeenCalled(); expect(close[2]).toHaveBeenCalledOnce();
  expect(screen.queryByRole('menu')).toBeNull();
});
it('supports close others and disables unavailable right-side actions', () => {
  const { close } = setup();
  fireEvent.contextMenu(screen.getAllByRole('tab')[2]!);
  expect(screen.getByRole('menuitem', { name: '关闭右侧标签' })).toBeDisabled();
  fireEvent.click(screen.getByRole('menuitem', { name: '关闭其他标签' }));
  expect(close[0]).toHaveBeenCalledOnce(); expect(close[1]).toHaveBeenCalledOnce(); expect(close[2]).not.toHaveBeenCalled();
});
it('uses existing close handlers and supports keyboard focus and dismissal', () => {
  const { close } = setup();
  const tab = screen.getAllByRole('tab')[0]!;
  fireEvent.keyDown(tab, { key: 'F10', shiftKey: true });
  expect(screen.getByRole('menuitem', { name: '关闭' })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: 'End' });
  expect(screen.getByRole('menuitem', { name: '关闭全部标签' })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
  expect(tab).toHaveFocus();
  fireEvent.contextMenu(tab);
  fireEvent.click(screen.getByRole('menuitem', { name: '关闭全部标签' }));
  close.forEach(callback => expect(callback).toHaveBeenCalledOnce());
});
