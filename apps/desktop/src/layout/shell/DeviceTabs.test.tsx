import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DeviceTabs } from '@/layout/shell/DeviceTabs';
import { enableWireless } from '@/lib/rpc';
import { useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';
import type { DeviceRuntime } from '@/types';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve({})) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));
vi.mock('@/lib/window/windows', () => ({ openPaneWindow: vi.fn() }));
vi.mock('@/lib/rpc', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, enableWireless: vi.fn() };
});

const MUMU: DeviceRuntime = {
  id: 'dev-a',
  name: 'MuMu',
  kind: 'emulator',
  uri: 'Android://127.0.0.1:7555/dev-a',
  resolution: [1080, 1920],
  fps: 20,
  status: 'connected',
};

const USB_PHONE: DeviceRuntime = {
  id: 'android:usb-x',
  name: 'SM S9180',
  kind: 'android',
  uri: 'Android:///?serial=R5CW13GQ7YR',
  resolution: [1080, 2400],
  fps: 0,
  status: 'connected',
};

const WIFI_PHONE: DeviceRuntime = {
  id: 'android:wifi-x',
  name: 'SM S9480',
  kind: 'android',
  uri: 'Android:///?serial=10.180.164.103:5555',
  resolution: [1080, 2400],
  fps: 0,
  status: 'connected',
};

const PHONE: DeviceRuntime = {
  id: 'dev-b',
  name: 'SM-G9980',
  kind: 'android',
  uri: 'Android://127.0.0.1:5037/dev-b',
  resolution: [1080, 1920],
  fps: 18,
  status: 'connected',
};

describe('顶部设备标签：哪台在执行哪份工作流', () => {
  beforeEach(() => {
    useDeviceStore.setState({ devices: [MUMU, PHONE], activeId: PHONE.id });
    useSessionStore.setState({
      running: { [MUMU.id]: true },
      runningWorkflowRoots: { [MUMU.id]: ['/p/甲/斗技'] },
    });
  });

  it('顶栏从设备标签开始，不重复渲染原生标题栏里的品牌标', () => {
    render(<DeviceTabs />);
    expect(screen.queryByRole('img', { name: 'GamePilot' })).not.toBeInTheDocument();
    expect(screen.getByTestId('device-tab-dev-a')).toBeInTheDocument();
    expect(screen.getByTestId('device-tab-dev-a').parentElement?.firstElementChild).toBe(
      screen.getByTestId('device-tab-dev-a'),
    );
  });

  it('正在执行的设备标工作流名；空闲设备不再标 fps（帧率只在底栏一处）', () => {
    render(<DeviceTabs />);

    expect(screen.getByText('MuMu').className).toContain('truncate');
    expect(screen.getByTestId('device-tab-dev-a')).toHaveTextContent('斗技');
    expect(screen.getByTestId('device-tab-dev-a').querySelector('button')?.getAttribute('title')).toContain(
      'MuMu · 运行中 · 斗技',
    );
    expect(screen.getByTestId('device-tab-dev-b')).not.toHaveTextContent('fps');
    expect(screen.getByTestId('device-tab-dev-b')).not.toHaveTextContent('斗技');
    expect(screen.getByText('2 台已连接 · 1 台在执行')).toBeInTheDocument();
    expect(screen.queryByText(/台运行中/)).not.toBeInTheDocument();
  });

  it('点正在执行的设备：跳到那台设备和它正在跑的脚本', async () => {
    const user = userEvent.setup();
    const switchWorkflow = vi.fn(() => Promise.resolve());
    useSessionStore.setState({
      currentWorkflow: {
        root: '/p/甲/百鬼',
        graphPath: '/p/甲/百鬼/graph.json',
        nodes: 0,
        edges: 0,
        recognizers: 0,
        templates: 0,
      },
      switchWorkflow,
    });
    render(<DeviceTabs />);

    await user.click(screen.getByText('MuMu'));
    expect(useDeviceStore.getState().activeId).toBe(MUMU.id);
    expect(switchWorkflow).toHaveBeenCalledWith('/p/甲/斗技');
  });

  it('「添加设备」跟在最后一个标签后面，打开设备弹层', async () => {
    const user = userEvent.setup();
    useUiStore.setState({ devicePopoverOpen: false });
    render(<DeviceTabs />);

    const add = screen.getByRole('button', { name: '添加设备' });
    expect(screen.getByTestId('device-tab-dev-b').nextElementSibling).toBe(add);
    await user.click(add);
    expect(useUiStore.getState().devicePopoverOpen).toBe(true);
  });

  it('超过四台仍显示全部设备并保留添加入口', () => {
    const devices = Array.from({ length: 12 }, (_, index) => ({
      ...PHONE,
      id: `many-${index}`,
      name: `设备 ${index}`,
    }));
    useDeviceStore.setState({ devices, activeId: devices[0]!.id });
    useSessionStore.setState({ running: {}, runningWorkflowRoots: {} });
    render(<DeviceTabs />);
    expect(screen.getAllByTestId(/^device-tab-many-/)).toHaveLength(12);
    expect(screen.getByText('12 台已连接')).toBeInTheDocument();
    expect(screen.queryByText(/上限 4/)).toBeNull();
    expect(screen.getByRole('button', { name: '添加设备' })).toBeEnabled();
  });

  it('没有设备时也能直接添加', () => {
    useDeviceStore.setState({ devices: [], activeId: undefined });
    render(<DeviceTabs />);

    expect(screen.getByRole('button', { name: '添加设备' })).toBeInTheDocument();
    expect(screen.getByText('0 台已连接')).toBeInTheDocument();
  });

  it('无线设备名字后显示 WiFi 图标，没有切换按钮', () => {
    useDeviceStore.setState({ devices: [WIFI_PHONE], activeId: WIFI_PHONE.id });
    render(<DeviceTabs />);

    expect(screen.getByRole('img', { name: '无线连接' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /切换无线/ })).not.toBeInTheDocument();
  });

  it('USB 安卓设备标签上可直接切无线，会话跟着挪到无线串口', async () => {
    const scan = vi.fn(() => Promise.resolve());
    const connect = vi.fn(() => Promise.resolve(true));
    const disconnect = vi.fn(() => Promise.resolve());
    const previous = {
      connect: useSessionStore.getState().connect,
      disconnect: useSessionStore.getState().disconnect,
    };
    useDeviceStore.setState({ devices: [USB_PHONE], activeId: USB_PHONE.id, scan });
    useSessionStore.setState({ connect, disconnect });
    vi.mocked(enableWireless).mockResolvedValue({
      ok: true,
      address: '192.168.1.5:5555',
      message: 'connected to 192.168.1.5:5555',
    });
    try {
      render(<DeviceTabs />);

      expect(screen.getByRole('img', { name: 'USB 连接' })).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: '切换无线 SM S9180' }));

      expect(enableWireless).toHaveBeenCalledWith('R5CW13GQ7YR');
      await waitFor(() =>
        expect(connect).toHaveBeenCalledWith(
          'android:192.168.1.5:5555',
          'Android:///?serial=192.168.1.5%3A5555',
        ),
      );
      expect(disconnect).toHaveBeenCalledWith('android:usb-x');
    } finally {
      useSessionStore.setState(previous);
    }
  });
});
