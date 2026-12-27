import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { DockExpandContext, NO_DOCK_EXPAND, type DockExpandValue } from '@/layout/docking/dock-expand-context';
import { DockPanelChromeContext } from '@/layout/docking/dock-panel-chrome-context';
import { ScreenExpandButton } from './ScreenExpandButton';

function renderInDock(expand: Partial<DockExpandValue>, panelId: string | null = 'screen') {
  const value: DockExpandValue = { ...NO_DOCK_EXPAND, canExpand: true, ...expand };
  return render(
    <DockExpandContext.Provider value={value}>
      <DockPanelChromeContext.Provider value={{ docked: true, headerTarget: null, panelId: panelId ?? undefined }}>
        <ScreenExpandButton />
      </DockPanelChromeContext.Provider>
    </DockExpandContext.Provider>,
  );
}

describe('标签条右侧的展开按钮', () => {
  it('未展开时显示「展开画面」，点击展开当前面板', () => {
    const toggleExpand = vi.fn();
    renderInDock({ toggleExpand });
    const button = screen.getByTestId('screen-expand');
    expect(button).toHaveAttribute('aria-label', '展开画面');
    expect(button).toHaveAttribute('title', '展开画面');
    expect(button).toHaveAttribute('aria-pressed', 'false');
    // 四角外扩的 Maximize 图标（VS Code 式面板展开），不是斜向双箭头的全屏图标
    expect(button.querySelector('svg')).toHaveClass('lucide-maximize');
    expect(button).not.toHaveAttribute('title', expect.stringContaining('全屏'));
    fireEvent.click(button);
    expect(toggleExpand).toHaveBeenCalledWith('screen');
  });

  it('当前面板已展开时显示「还原画面」，再点还原', () => {
    const toggleExpand = vi.fn();
    renderInDock({ expandedPanelId: 'screen', toggleExpand });
    const button = screen.getByTestId('screen-expand');
    expect(button).toHaveAttribute('aria-label', '还原画面');
    expect(button).toHaveAttribute('title', '还原画面');
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(button.querySelector('svg')).toHaveClass('lucide-minimize');
    fireEvent.click(button);
    expect(toggleExpand).toHaveBeenCalledWith('screen');
  });

  it('展开的是别的面板时，本面板仍显示「展开画面」', () => {
    renderInDock({ expandedPanelId: 'chat' });
    expect(screen.getByTestId('screen-expand')).toHaveAttribute('aria-label', '展开画面');
  });

  it('独立窗口 / 没有停靠区时不显示', () => {
    render(<ScreenExpandButton />);
    expect(screen.queryByTestId('screen-expand')).toBeNull();
  });

  it('不在停靠面板里（没有 panelId）时不显示', () => {
    renderInDock({}, null);
    expect(screen.queryByTestId('screen-expand')).toBeNull();
  });
});