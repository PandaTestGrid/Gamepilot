/**
 * 无线连接弹窗：mDNS 发现 / 配对 / 手动地址 / USB 转无线。
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WirelessDialog } from '@/features/device/controls/WirelessDialog';
import { connectWirelessDevice, enableWireless, pairWirelessDevice, scanWirelessServices } from '@/lib/rpc';
import { useDeviceStore } from '@/stores/device.store';
import type { DeviceRuntime } from '@/types';

vi.mock('@/lib/rpc', () => ({
  scanWirelessServices: vi.fn(),
  connectWirelessDevice: vi.fn(),
  pairWirelessDevice: vi.fn(),
  enableWireless: vi.fn(),
}));

const CONNECT_SERVICE = {
  name: 'adb-73UG-abc',
  service: '_adb-tls-connect._tcp',
  address: '192.168.1.5:37099',
  pairing: false,
  connect: true,
} as const;

const PAIRING_SERVICE = {
  name: 'adb-73UG-pair',
  service: '_adb-tls-pairing._tcp',
  address: '192.168.1.5:37123',
  pairing: true,
  connect: false,
} as const;

function androidDevice(overrides: Partial<DeviceRuntime> = {}): DeviceRuntime {
  return {
    id: 'android:R5CW13GQ7YR',
    name: 'SM S9180',
    uri: 'Android:///?serial=R5CW13GQ7YR',
    kind: 'android',
    status: 'discovered',
    resolution: null,
    fps: 0,
    ...overrides,
  };
}

beforeEach(() => {
  vi.mocked(scanWirelessServices).mockReset();
  vi.mocked(connectWirelessDevice).mockReset();
  vi.mocked(pairWirelessDevice).mockReset();
  vi.mocked(enableWireless).mockReset();

  vi.mocked(scanWirelessServices).mockResolvedValue({ services: [], supported: true, error: null });
  vi.mocked(connectWirelessDevice).mockResolvedValue({
    ok: true,
    address: '192.168.1.5:37099',
    message: 'connected to 192.168.1.5:37099',
  });
  vi.mocked(pairWirelessDevice).mockResolvedValue({
    ok: true,
    address: '192.168.1.5:37123',
    message: 'Successfully paired to 192.168.1.5:37123',
  });
  vi.mocked(enableWireless).mockResolvedValue({
    ok: true,
    address: '192.168.1.5:5555',
    message: 'connected to 192.168.1.5:5555',
  });
  useDeviceStore.setState({ devices: [], scan: vi.fn(() => Promise.resolve()) });
});

describe('无线连接', () => {
  it('列出的已配对设备点连接即 adb connect', async () => {
    vi.mocked(scanWirelessServices).mockResolvedValue({
      services: [CONNECT_SERVICE],
      supported: true,
      error: null,
    });
    const user = userEvent.setup();
    render(<WirelessDialog onClose={vi.fn()} />);

    await user.click(await screen.findByRole('button', { name: '连接 192.168.1.5:37099' }));

    expect(connectWirelessDevice).toHaveBeenCalledWith('192.168.1.5:37099');
    expect(await screen.findByText('已连接 192.168.1.5:37099')).toBeInTheDocument();
  });

  it('配对服务要输入配对码，配对后自动连上同主机的连接端口', async () => {
    vi.mocked(scanWirelessServices)
      .mockResolvedValueOnce({ services: [PAIRING_SERVICE], supported: true, error: null })
      .mockResolvedValueOnce({ services: [CONNECT_SERVICE], supported: true, error: null });
    const user = userEvent.setup();
    render(<WirelessDialog onClose={vi.fn()} />);

    await user.click(await screen.findByRole('button', { name: '配对' }));
    await user.type(screen.getByPlaceholderText('手机上的配对码'), '123456');
    await user.click(screen.getByRole('button', { name: '确定' }));

    expect(pairWirelessDevice).toHaveBeenCalledWith('192.168.1.5:37123', '123456');
    expect(connectWirelessDevice).toHaveBeenCalledWith('192.168.1.5:37099');
  });

  it('配对失败时显示 adb 的原因，不继续连接', async () => {
    vi.mocked(scanWirelessServices).mockResolvedValue({
      services: [PAIRING_SERVICE],
      supported: true,
      error: null,
    });
    vi.mocked(pairWirelessDevice).mockResolvedValue({
      ok: false,
      address: '192.168.1.5:37123',
      message: 'Failed: Wrong password',
    });
    const user = userEvent.setup();
    render(<WirelessDialog onClose={vi.fn()} />);

    await user.click(await screen.findByRole('button', { name: '配对' }));
    await user.type(screen.getByPlaceholderText('手机上的配对码'), '000000');
    await user.click(screen.getByRole('button', { name: '确定' }));

    expect(await screen.findByText('Failed: Wrong password')).toBeInTheDocument();
    expect(connectWirelessDevice).not.toHaveBeenCalled();
  });

  it('手动输入 IP 也能连', async () => {
    const user = userEvent.setup();
    render(<WirelessDialog onClose={vi.fn()} />);

    await user.type(screen.getByPlaceholderText('IP:端口（默认 5555）'), '10.0.0.8');
    await user.click(screen.getByRole('button', { name: '连接' }));

    expect(connectWirelessDevice).toHaveBeenCalledWith('10.0.0.8');
  });

  it('USB 设备可以一键转无线；已经带端口的无线串口不算 USB', async () => {
    useDeviceStore.setState({
      devices: [
        androidDevice(),
        androidDevice({
          id: 'android:192.168.1.5:5555',
          name: 'SM S9480',
          uri: 'Android:///?serial=192.168.1.5:5555',
        }),
      ],
      scan: vi.fn(() => Promise.resolve()),
    });
    const user = userEvent.setup();
    render(<WirelessDialog onClose={vi.fn()} />);

    const buttons = await screen.findAllByRole('button', { name: '转无线' });
    expect(buttons).toHaveLength(1);
    await user.click(buttons[0] as HTMLElement);

    expect(enableWireless).toHaveBeenCalledWith('R5CW13GQ7YR');
    expect(await screen.findByText('已切换到无线 192.168.1.5:5555，可以拔掉 USB')).toBeInTheDocument();
  });

  it('adb 太旧时提示只能手动输地址', async () => {
    vi.mocked(scanWirelessServices).mockResolvedValue({ services: [], supported: false, error: null });
    render(<WirelessDialog onClose={vi.fn()} />);

    expect(await screen.findByText('当前 adb 不支持 mDNS 发现，只能手动输地址')).toBeInTheDocument();
  });
});
