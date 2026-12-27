import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';
import { PcControlSplitButton } from './PcControlSplitButton';

const disconnect = vi.fn<(deviceId: string) => Promise<void>>(() => Promise.resolve());
const connect = vi.fn<(deviceId: string, uri: string) => Promise<boolean>>(() => Promise.resolve(true));

beforeEach(() => {
  disconnect.mockClear();
  connect.mockClear();
  useUiStore.setState({ controlMode: true });
  useSessionStore.setState({ disconnect, connect });
});

describe('PC 本机窗口的「控制」连体按钮', () => {
  it('左半开关仍然控制画面控制开关', () => {
    render(<PcControlSplitButton deviceId="windows:100" uri="Windows:///?hwnd=100&post=sync" connected />);
    const toggle = screen.getByRole('button', { name: '控制' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(toggle);
    expect(useUiStore.getState().controlMode).toBe(false);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });

  it('右半菜单列出前台控制 / 后台控制 / 桌面应用，当前投递方式打勾', () => {
    render(<PcControlSplitButton deviceId="windows:100" uri="Windows:///?hwnd=100&post=sync" connected />);
    fireEvent.click(screen.getByRole('button', { name: '控制方式' }));
    const menu = screen.getByRole('menu', { name: '控制方式' });
    const options = within(menu).getAllByRole('menuitemradio');
    expect(options.map((item) => item.textContent?.trim())).toEqual(['前台控制', '后台控制', '桌面应用']);
    expect(within(menu).getByRole('menuitemradio', { name: '后台控制' })).toHaveAttribute('aria-checked', 'true');
    expect(within(menu).getByRole('menuitemradio', { name: '前台控制' })).toHaveAttribute('aria-checked', 'false');
  });

  it('选「前台控制」：先断开再按新 URI 重连，让 post 立刻生效', async () => {
    render(<PcControlSplitButton deviceId="windows:100" uri="Windows:///?hwnd=100&post=sync" connected />);
    fireEvent.click(screen.getByRole('button', { name: '控制方式' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: '前台控制' }));
    await waitFor(() => expect(connect).toHaveBeenCalledWith('windows:100', 'Windows:///?hwnd=100&post=global'));
    expect(disconnect).toHaveBeenCalledWith('windows:100');
    expect(disconnect.mock.invocationCallOrder[0]).toBeLessThan(connect.mock.invocationCallOrder[0]!);
    expect(screen.queryByRole('menu', { name: '控制方式' })).toBeNull();
  });

  it('选「后台控制」：post=hybrid&strategy=uia 的桌面应用连接切成后台同步消息', async () => {
    render(<PcControlSplitButton deviceId="windows:100" uri="Windows:///?hwnd=100&post=hybrid&strategy=uia" connected />);
    fireEvent.click(screen.getByRole('button', { name: '控制方式' }));
    expect(screen.getByRole('menuitemradio', { name: '桌面应用' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: '后台控制' }));
    await waitFor(() => expect(connect).toHaveBeenCalledWith('windows:100', 'Windows:///?hwnd=100&post=sync'));
  });

  it('点了当前已经在用的方式：只收起菜单，不重连', () => {
    render(<PcControlSplitButton deviceId="windows:100" uri="Windows:///?hwnd=100&post=global" connected />);
    fireEvent.click(screen.getByRole('button', { name: '控制方式' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: '前台控制' }));
    expect(screen.queryByRole('menu', { name: '控制方式' })).toBeNull();
    expect(disconnect).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it('设备没连上：选项禁用，点了不重连', () => {
    render(<PcControlSplitButton deviceId="windows:100" uri="Windows:///?hwnd=100&post=sync" connected={false} />);
    fireEvent.click(screen.getByRole('button', { name: '控制方式' }));
    const option = screen.getByRole('menuitemradio', { name: '前台控制' });
    expect(option).toBeDisabled();
    fireEvent.click(option);
    expect(disconnect).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });
});
describe('macOS 本机窗口的控制方式', () => {
  it('菜单只有前台控制 / 后台控制，默认 pid 勾选后台；选前台按 Mac URI 重连', async () => {
    render(<PcControlSplitButton deviceId="macos:89" uri="Mac:///?window=89" connected />);
    fireEvent.click(screen.getByRole('button', { name: '控制方式' }));
    const menu = screen.getByRole('menu', { name: '控制方式' });
    const options = within(menu).getAllByRole('menuitemradio');
    expect(options.map((item) => item.textContent?.trim())).toEqual(['前台控制', '后台控制']);
    expect(within(menu).getByRole('menuitemradio', { name: '后台控制' })).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(within(menu).getByRole('menuitemradio', { name: '前台控制' }));
    await waitFor(() =>
      expect(connect).toHaveBeenCalledWith('macos:89', 'Mac:///?window=89&post=global'),
    );
    expect(disconnect).toHaveBeenCalledWith('macos:89');
  });

  it('前台切回后台去掉 post 参数', async () => {
    render(<PcControlSplitButton deviceId="macos:89" uri="Mac:///?window=89&post=global" connected />);
    fireEvent.click(screen.getByRole('button', { name: '控制方式' }));
    expect(screen.getByRole('menuitemradio', { name: '前台控制' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: '后台控制' }));
    await waitFor(() => expect(connect).toHaveBeenCalledWith('macos:89', 'Mac:///?window=89'));
  });
});
