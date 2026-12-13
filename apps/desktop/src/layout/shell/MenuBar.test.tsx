/**
 * 顶部菜单栏（UE 的 File / Window / Tools / Help 那一行）：
 * 文件 → 打开资产面板；工具 → 自检 / 重启 / 恢复默认布局；帮助 → 关于；窗口 → WindowMenu。
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { listen } from '@tauri-apps/api/event';
import { MenuBar } from '@/layout/shell/MenuBar';
import { useEngineStore } from '@/stores/engine.store';
import { useGraphStore } from '@/stores/graph.store';
import { useUiStore } from '@/stores/ui.store';
import { useExtensionManager } from '@/features/extensions/extension-manager.store';

vi.mock('@/lib/rpc/training-datasets', () => ({
  listTrainingDatasets: vi.fn(() => Promise.resolve({ datasets: [] })),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve({})) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));

const windowActions = vi.hoisted(() => ({
  close: vi.fn(() => Promise.resolve()),
  minimize: vi.fn(() => Promise.resolve()),
  toggleMaximize: vi.fn(() => Promise.resolve()),
  isFullscreen: vi.fn(() => Promise.resolve(false)),
  onResized: vi.fn((_handler: () => void) => Promise.resolve(() => undefined)),
}));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => windowActions }));

const platform = vi.hoisted(() => ({ macOS: false }));
vi.mock('@/lib/platform', () => ({ isMacOS: () => platform.macOS }));

it('右上角关闭按钮调用原生窗口关闭', async () => {
  render(<MenuBar />);
  await userEvent.click(screen.getByRole('button', { name: /^关闭$/ }));
  expect(windowActions.close).toHaveBeenCalledOnce();
});

beforeEach(() => {
  useExtensionManager.setState({ open: false, side: 'left' });
  useUiStore.setState({
    leftPaneOpen: true,
    rightPaneOpen: true,
    materialOpen: true,
    flowDockOpen: false,
    flowDockTab: 'console',
    dockOpen: false,
    dockTab: 'events',
  });
  useEngineStore.setState({ status: 'ready', info: 'engine test', missingMethods: [] });
});

afterEach(() => {
  platform.macOS = false;
  windowActions.isFullscreen.mockResolvedValue(false);
});

describe('菜单栏', () => {
  it('顶部不再重复提供扩展入口', () => {
    render(<MenuBar />);
    expect(screen.getByRole('button', { name: '设置' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '扩展' })).not.toBeInTheDocument();
  });
  it('打开资产面板会从扩展切回工作区', async () => {
    useExtensionManager.setState({ open: true });
    useUiStore.setState({ rightPaneOpen: false });
    render(<MenuBar />);
    await userEvent.click(screen.getByText('文件'));
    await userEvent.click(screen.getByTestId('menu-file-assets'));
    expect(useExtensionManager.getState().open).toBe(false);
    expect(useUiStore.getState().rightPaneOpen).toBe(true);
  });
  it('模型训练入口移出工具菜单，不重复展示', async () => {
    const user = userEvent.setup();
    render(<MenuBar />);
    await user.click(screen.getByText('工具'));
    expect(screen.queryByTestId('menu-tools-training')).not.toBeInTheDocument();
    expect(screen.queryByText('模型训练')).not.toBeInTheDocument();
  });
  it('自绘标题栏：logo + 菜单 + 窗口控件（原生标题栏已关掉）', () => {
    render(<MenuBar />);

    expect(screen.getByTitle('GamePilot')).toBeInTheDocument();
    expect(screen.getByTestId('menu-bar')).toHaveAttribute('data-tauri-drag-region');
    expect(screen.getByLabelText('最小化')).toBeInTheDocument();
    expect(screen.getByLabelText('最大化')).toBeInTheDocument();
    expect(screen.getByLabelText('关闭')).toBeInTheDocument();
  });

  it('macOS 用系统红绿灯和系统菜单栏，窗口里不画文字菜单', () => {
    platform.macOS = true;
    render(<MenuBar />);

    // 原生标题栏 + Overlay，红绿灯由系统画；前端留出它们的宽度
    expect(screen.getByTestId('macos-traffic-lights')).toBeInTheDocument();
    expect(screen.queryByLabelText('最小化')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('最大化')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('关闭')).not.toBeInTheDocument();
    // 菜单搬到屏幕顶部（src-tauri/src/menu.rs），窗口里只留图标入口
    expect(screen.queryByText('文件')).not.toBeInTheDocument();
    expect(screen.queryByText('窗口')).not.toBeInTheDocument();
    expect(screen.getByTestId('window-menu-button')).toHaveAccessibleName('面板与布局');
    expect(screen.getByTitle('GamePilot')).toBeInTheDocument();
  });

  it('全屏时收掉红绿灯空位，退出全屏再恢复', async () => {
    platform.macOS = true;
    windowActions.isFullscreen.mockResolvedValue(true);
    render(<MenuBar />);

    await waitFor(() => expect(screen.queryByTestId('macos-traffic-lights')).not.toBeInTheDocument());

    // 退出全屏：resize 回调里重新读一次 isFullscreen
    windowActions.isFullscreen.mockResolvedValue(false);
    const sync = windowActions.onResized.mock.calls.at(-1)?.[0];
    act(() => sync?.());
    await waitFor(() => expect(screen.getByTestId('macos-traffic-lights')).toBeInTheDocument());
  });

  it('系统菜单项通过 app-menu 事件触发同一套动作', async () => {
    platform.macOS = true;
    const undoFlow = vi.fn(() => Promise.resolve(true));
    useGraphStore.setState({ undoFlow });
    render(<MenuBar />);

    await waitFor(() => expect(vi.mocked(listen)).toHaveBeenCalledWith('app-menu', expect.any(Function)));
    const handler = vi.mocked(listen).mock.calls.at(-1)?.[1] as (event: { payload: string }) => void;
    act(() => handler({ payload: 'edit.undo' }));
    expect(undoFlow).toHaveBeenCalledOnce();
  });

  it('四组菜单都在，窗口菜单是 WindowMenu（面板列表可展开）', () => {
    render(<MenuBar />);

    expect(screen.getByText('文件')).toBeInTheDocument();
    expect(screen.getByText('窗口')).toBeInTheDocument();
    expect(screen.getByText('工具')).toBeInTheDocument();
    expect(screen.getByText('帮助')).toBeInTheDocument();

    // 窗口菜单仍由 WindowMenu 提供（面板 / 布局 / 全屏）
    expect(screen.getByTestId('window-menu-button')).toBeInTheDocument();
  });

  it('编辑 → 撤销 / 重做调用流程画布的撤销栈；运行菜单在', async () => {
    const user = userEvent.setup();
    const undoFlow = vi.fn(() => Promise.resolve(true));
    const redoFlow = vi.fn(() => Promise.resolve(true));
    useGraphStore.setState({ undoFlow, redoFlow });
    render(<MenuBar />);

    await user.click(screen.getByText('编辑'));
    await user.click(screen.getByTestId('menu-edit-undo'));
    expect(undoFlow).toHaveBeenCalledTimes(1);

    await user.click(screen.getByText('编辑'));
    await user.click(screen.getByTestId('menu-edit-redo'));
    expect(redoFlow).toHaveBeenCalledTimes(1);

    expect(screen.getByText('运行')).toBeInTheDocument();
  });

  it('文件 → 打开资产面板：右栏展开', async () => {
    const user = userEvent.setup();
    useUiStore.setState({ rightPaneOpen: false });
    render(<MenuBar />);

    await user.click(screen.getByText('文件'));
    await user.click(screen.getByTestId('menu-file-assets'));

    expect(useUiStore.getState().rightPaneOpen).toBe(true);
    expect(screen.queryByTestId('menu-file')).not.toBeInTheDocument();
  });

  it('工具 → 引擎自检 / 重启引擎；恢复默认布局连显隐一起复位', async () => {
    const user = userEvent.setup();
    const selfCheck = vi.fn(() => Promise.resolve());
    const restart = vi.fn(() => Promise.resolve());
    useEngineStore.setState({ selfCheck, restart });
    useUiStore.setState({ leftPaneOpen: false, rightPaneOpen: false, dockOpen: true });
    render(<MenuBar />);

    await user.click(screen.getByText('工具'));
    await user.click(screen.getByTestId('menu-tools-selfcheck'));
    expect(selfCheck).toHaveBeenCalledTimes(1);

    await user.click(screen.getByText('工具'));
    await user.click(screen.getByTestId('menu-tools-restart'));
    expect(restart).toHaveBeenCalledTimes(1);

    await user.click(screen.getByText('工具'));
    await user.click(screen.getByTestId('menu-tools-reset-layout'));
    expect(useUiStore.getState()).toMatchObject({
      leftPaneOpen: true,
      rightPaneOpen: true,
      dockOpen: false,
    });
  });

  it('帮助 → 关于：弹出版本信息，点关闭收起', async () => {
    const user = userEvent.setup();
    render(<MenuBar />);

    await user.click(screen.getByText('帮助'));
    await user.click(screen.getByTestId('menu-help-about'));

    expect(screen.getByTestId('about-dialog')).toHaveTextContent('GamePilot');
    expect(screen.getByTestId('about-dialog')).toHaveTextContent('v0.1.0');

    await user.click(screen.getByTestId('about-close'));
    expect(screen.queryByTestId('about-dialog')).not.toBeInTheDocument();
  });

  it('点菜单外 / Esc 收起', async () => {
    const user = userEvent.setup();
    render(<MenuBar />);

    await user.click(screen.getByText('文件'));
    expect(screen.getByTestId('menu-file')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('menu-file')).not.toBeInTheDocument();

    await user.click(screen.getByText('工具'));
    await user.click(document.body);
    expect(screen.queryByTestId('menu-tools')).not.toBeInTheDocument();
  });
});
