import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RightColumn } from './RightColumn';
import { useExtensionManager } from '@/features/extensions/extension-manager.store';
import { DEFAULT_SIDEBAR_ORDER, useSidebarViewStore } from '@/stores/sidebar-view.store';

vi.mock('@/features/library/WorkspaceLibraryPane', () => ({ WorkspaceLibraryPane: () => <div data-testid="workspace-tree">工作区树</div> }));
vi.mock('@/features/extensions/ExtensionManagerPane', () => ({ ExtensionManagerPane: () => <div data-testid="extension-manager">扩展管理</div> }));
vi.mock('./ContentBrowserPane', () => ({ ContentBrowserPane: () => <div data-testid="materials-grid">素材网格</div> }));
beforeEach(() => { localStorage.clear(); useExtensionManager.setState({ open: false, side: 'left' }); useSidebarViewStore.setState({ view: 'workspace', order: [...DEFAULT_SIDEBAR_ORDER] }); });

describe('右侧面板切换', () => {
  it('默认工作区，点击扩展在同一栏切换，再切回工作区', () => {
    render(<RightColumn />);
    expect(screen.getByTestId('workspace-tree')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '扩展' }));
    expect(screen.getByRole('tab', { name: '扩展' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('extension-manager')).toBeInTheDocument();
    expect(screen.queryByTestId('workspace-tree')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: '工作区' }));
    expect(screen.getByTestId('workspace-tree')).toBeInTheDocument();
    expect(screen.queryByTestId('extension-manager')).toBeNull();
    expect(screen.queryByText('详情')).toBeNull();
  });
  it('展开列表可切换，选择后收起', () => {
    render(<RightColumn />);
    fireEvent.click(screen.getByRole('button', { name: '展开面板列表' }));
    const row = screen.getByRole('button', { name: '扩展' });
    row.focus();
    fireEvent.click(row);
    expect(screen.getByRole('tab', { name: '扩展' })).toHaveFocus();
    expect(screen.getByTestId('extension-manager')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '展开面板列表' })).toHaveAttribute('aria-expanded', 'false');
  });
  it('支持方向键切换，以及设置入口打开扩展', () => {
    render(<RightColumn />);
    const workspace = screen.getByRole('tab', { name: '工作区' });
    workspace.focus();
    fireEvent.keyDown(workspace, { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: '素材' })).toHaveFocus();
    expect(screen.getByTestId('materials-grid')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('tab', { name: '素材' }), { key: 'ArrowRight' });
    expect(screen.getByRole('tab', { name: '扩展' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('tab', { name: '扩展' }), { key: 'Home' });
    expect(workspace).toHaveFocus();
    act(() => useExtensionManager.getState().show());
    expect(screen.getByTestId('extension-manager')).toBeInTheDocument();
  });
});
