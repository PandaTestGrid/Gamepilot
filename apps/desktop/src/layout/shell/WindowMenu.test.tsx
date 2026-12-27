/**
 * 顶部条「窗口」菜单（UE Window 菜单）：
 * 面板勾选、日志 Tab、布局预设/保存/加载/移除、全屏入口。
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CUSTOM_LAYOUTS_KEY } from '@/layout/shell/custom-layouts';
import { SHELL_LAYOUT, registerLayoutGroup } from '@/layout/shell/layout-specs';
import { WindowMenu } from '@/layout/shell/WindowMenu';
import { useUiStore } from '@/stores/ui.store';
import { useSidebarViewStore } from '@/stores/sidebar-view.store';
import { useExtensionManager } from '@/features/extensions/extension-manager.store';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve({})) }));

const DEFAULT_UI = {
  leftPaneOpen: true,
  editorPaneOpen: true,
  rightPaneOpen: true,
  materialOpen: true,
  flowDockOpen: false,
  flowDockTab: 'console' as const,
  dockOpen: false,
  dockTab: 'events' as const,
};

beforeEach(() => {
  localStorage.clear();
  useUiStore.setState(DEFAULT_UI);
  useSidebarViewStore.setState({ view: 'workspace' });
  useExtensionManager.setState({ open: false, side: 'left' });
});

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

async function openMenu(): Promise<void> {
  const user = userEvent.setup();
  await user.click(screen.getByTestId('window-menu-button'));
  expect(screen.getByTestId('window-menu')).toBeInTheDocument();
}

describe('窗口菜单：面板显隐', () => {
  it('勾选项与 store 同步；点一下切换', async () => {
    const user = userEvent.setup();
    render(<WindowMenu />);
    await openMenu();

    const left = screen.getByRole('menuitemcheckbox', { name: '画面栏（投屏）' });
    expect(left).toHaveAttribute('aria-checked', 'true');
    await user.click(left);
    expect(useUiStore.getState().leftPaneOpen).toBe(false);
    expect(left).toHaveAttribute('aria-checked', 'false');

    const materials = screen.getByRole('menuitemcheckbox', { name: '素材（右栏）' });
    expect(materials).toHaveAttribute('aria-checked', 'false');
    await user.click(materials);
    expect(useSidebarViewStore.getState().view).toBe('materials');
    expect(materials).toHaveAttribute('aria-checked', 'true');
    await user.click(materials);
    expect(useSidebarViewStore.getState().view).toBe('workspace');
  });

  it('工作流（编辑区）：勾选式收起中间栏', async () => {
    const user = userEvent.setup();
    render(<WindowMenu />);
    await openMenu();

    const editor = screen.getByRole('menuitemcheckbox', { name: '工作流（编辑区）' });
    expect(editor).toHaveAttribute('aria-checked', 'true');
    await user.click(editor);
    expect(useUiStore.getState().editorPaneOpen).toBe(false);
    expect(editor).toHaveAttribute('aria-checked', 'false');
  });

  it('工作区（右栏）/ 控制台 / 调试抽屉：打开对应的那一格', async () => {
    const user = userEvent.setup();
    useUiStore.setState({ rightPaneOpen: false });
    render(<WindowMenu />);
    await openMenu();

    await user.click(screen.getByRole('menuitemcheckbox', { name: '工作区（右栏）' }));
    expect(useUiStore.getState().rightPaneOpen).toBe(true);

    await user.click(screen.getByRole('menuitemcheckbox', { name: '调试抽屉' }));
    expect(useUiStore.getState().dockOpen).toBe(true);

    await user.click(screen.getByRole('menuitemcheckbox', { name: '控制台（底部抽屉）' }));
    expect(useUiStore.getState()).toMatchObject({ dockOpen: true, dockTab: 'console' });
  });

  it('日志分组：切底栏 Tab 并展开抽屉', async () => {
    const user = userEvent.setup();
    render(<WindowMenu />);
    await openMenu();

    await user.click(screen.getByRole('menuitemcheckbox', { name: '日志' }));
    expect(useUiStore.getState()).toMatchObject({ dockOpen: true, dockTab: 'logs' });

    await user.click(screen.getByRole('menuitemcheckbox', { name: '运行记录' }));
    expect(useUiStore.getState()).toMatchObject({ dockOpen: true, dockTab: 'timeline' });
  });
});

describe('窗口菜单：布局', () => {
  it('布局预设应用到已挂载的分组，并收起菜单', async () => {
    const user = userEvent.setup();
    const applied: Array<Record<string, number>> = [];
    const unregister = registerLayoutGroup(SHELL_LAYOUT.id, (panels) => {
      applied.push({ ...panels });
      return { ...panels };
    });
    render(<WindowMenu />);
    await openMenu();

    await user.click(screen.getByRole('menuitem', { name: '画面优先' }));

    expect(applied).toHaveLength(1);
    expect(applied[0]).toEqual({ screen: 52, graph: 28, right: 20 });
    expect(screen.queryByTestId('window-menu')).not.toBeInTheDocument();
    unregister();
  });

  it('恢复默认布局：尺寸回到均衡，面板显隐回到默认', async () => {
    const user = userEvent.setup();
    useUiStore.setState({
      leftPaneOpen: false,
      editorPaneOpen: false,
      rightPaneOpen: false,
      materialOpen: false,
      dockOpen: true,
    });
    render(<WindowMenu />);
    await openMenu();

    await user.click(screen.getByRole('menuitem', { name: '恢复默认布局' }));

    expect(useUiStore.getState()).toMatchObject(DEFAULT_UI);
    expect(screen.queryByTestId('window-menu')).not.toBeInTheDocument();
  });

  it('保存布局：命名后写进 localStorage，出现在「已保存的布局」里，可加载/移除', async () => {
    const user = userEvent.setup();
    render(<WindowMenu />);
    await openMenu();

    await user.click(screen.getByTestId('window-menu-save-layout'));
    const input = screen.getByTestId('window-menu-layout-name');
    await user.clear(input);
    await user.type(input, '我的布局');
    await user.click(screen.getByTestId('window-menu-save-confirm'));

    expect(screen.getByText('已保存的布局')).toBeInTheDocument();
    expect(screen.getByText('我的布局')).toBeInTheDocument();
    const stored = JSON.parse(localStorage.getItem(CUSTOM_LAYOUTS_KEY) ?? '{}') as Record<string, unknown>;
    expect(Object.keys(stored)).toEqual(['我的布局']);

    // 加载：菜单收起
    await user.click(screen.getByText('我的布局'));
    expect(screen.queryByTestId('window-menu')).not.toBeInTheDocument();

    // 移除：再打开菜单，点垃圾桶
    await user.click(screen.getByTestId('window-menu-button'));
    await user.click(screen.getByRole('button', { name: '移除布局 我的布局' }));
    expect(screen.queryByText('我的布局')).not.toBeInTheDocument();
    expect(localStorage.getItem(CUSTOM_LAYOUTS_KEY)).toBe('{}');
  });
});

describe('窗口菜单：全屏与关闭', () => {
  it('全屏入口点了不崩（没有 Tauri 环境时静默失败）', async () => {
    const user = userEvent.setup();
    render(<WindowMenu />);
    await openMenu();

    await user.click(screen.getByTestId('window-menu-fullscreen'));
    // 异步失败也要被 catch 掉；菜单本身不崩
    await waitFor(() => expect(screen.getByTestId('window-menu')).toBeInTheDocument());
  });

  it('F11 触发全屏（无 Tauri 也不抛错）', () => {
    render(<WindowMenu />);
    expect(() => fireEvent.keyDown(window, { key: 'F11' })).not.toThrow();
  });

  it('点菜单外 / Esc 收起', async () => {
    const user = userEvent.setup();
    render(<WindowMenu />);
    await openMenu();

    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('window-menu')).not.toBeInTheDocument();

    await openMenu();
    await user.click(document.body);
    expect(screen.queryByTestId('window-menu')).not.toBeInTheDocument();
  });
});
