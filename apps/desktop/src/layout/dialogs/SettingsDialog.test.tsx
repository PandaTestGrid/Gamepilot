/**
 * 设置弹窗（Cursor Settings 式）：左分类、右内容；常用项可操作。
 */
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SettingsDialog } from '@/layout/dialogs/SettingsDialog';
import { useEngineStore } from '@/stores/engine.store';
import { useUiStore } from '@/stores/ui.store';
import { useExtensionManager } from '@/features/extensions/extension-manager.store';

vi.mock('@/lib/rpc/extensions', () => ({ listExtensions: vi.fn().mockResolvedValue({ root: '', extensions: [] }) }));

beforeEach(() => {
  useUiStore.setState({
    settingsOpen: true,
    settingsTab: 'general',
    leftPaneOpen: true,
    rightPaneOpen: true,
    flowDockOpen: false,
    materialOpen: true,
  });
  useEngineStore.setState({ status: 'ready', info: 'engine test', missingMethods: [] });
});

describe('设置弹窗', () => {
  it('关闭时不渲染；打开时默认在「通用」，可以切分类', async () => {
    useUiStore.setState({ settingsOpen: false });
    const { rerender } = render(<SettingsDialog />);
    expect(screen.queryByTestId('settings-dialog')).toBeNull();

    useUiStore.setState({ settingsOpen: true });
    rerender(<SettingsDialog />);
    expect(screen.getByTestId('settings-dialog')).toBeInTheDocument();
    expect(screen.getByText('面板显隐（和标题栏右侧那三枚开关同步）')).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole('button', { name: '布局' }));
    expect(screen.getByText(/一键预设/)).toBeInTheDocument();
  });

  it('通用里的开关直接改 ui.store', () => {
    render(<SettingsDialog />);

    fireEvent.click(screen.getAllByRole('checkbox')[0]!);
    expect(useUiStore.getState().leftPaneOpen).toBe(false);
  });

  it('引擎页显示状态并可自检 / 重启', async () => {    const selfCheck = vi.fn(() => Promise.resolve());
    const restart = vi.fn(() => Promise.resolve());
    useEngineStore.setState({ selfCheck, restart });
    const user = userEvent.setup();
    render(<SettingsDialog />);

    await user.click(screen.getByRole('button', { name: '引擎' }));
    expect(screen.getByText('引擎已就绪')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '引擎自检' }));
    expect(selfCheck).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '重启引擎' }));
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('AI 自动页可配置 Base URL / 模型 / Key', async () => {
    const user = userEvent.setup();
    render(<SettingsDialog />);
    await user.click(screen.getByRole('button', { name: 'AI 自动' }));
    expect(screen.getByTestId('jev-model-base-url')).toHaveValue('https://tokenapi.happyelements.net/v1/systemone');
    expect(screen.getByTestId('jev-model-id')).toHaveValue('typesafe/jev-1.14.0');
    expect(screen.getByTestId('jev-model-key')).toBeInTheDocument();
  });

  it('redirects extension settings to the dockable manager instead of duplicate installation controls', async () => {
    useExtensionManager.setState({ open: false, side: 'right' });
    render(<SettingsDialog />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '扩展' }));
    expect(useUiStore.getState().settingsTab).toBe('extensions');
    expect(screen.getByTestId('extension-settings')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '安装 ZIP…' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '打开扩展管理' }));
    expect(useExtensionManager.getState()).toMatchObject({ open: true, side: 'right' });
    expect(useUiStore.getState().settingsOpen).toBe(false);
    expect(screen.queryByTestId('settings-dialog')).not.toBeInTheDocument();
  });

  it('点 X 关闭设置', () => {
    render(<SettingsDialog />);
    fireEvent.click(screen.getByRole('button', { name: '关闭设置' }));
    expect(useUiStore.getState().settingsOpen).toBe(false);
  });
});
