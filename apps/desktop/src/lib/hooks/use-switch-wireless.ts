/**
 * 把 USB 安卓设备切到无线（adb over Wi-Fi）：`adb tcpip` + 自动读 IP + `adb connect`，
 * 正在投屏的会话跟着挪到无线串口上。
 *
 * 设备弹层里的行和设备标签条都要这个动作，逻辑收在这里，避免两处各写一份、
 * 连 toast 文案都不同步。
 */
import { useCallback, useState } from 'react';

import { usbSerial } from '@/lib/device/device-kinds';
import { enableWireless } from '@/lib/rpc';
import { useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';
import { useToastStore } from '@/stores/toast.store';
import type { DeviceRuntime } from '@/types';

export interface SwitchWirelessControl {
  /** 正在切换的设备 id（按钮禁用/转圈） */
  readonly switchingId: string | null;
  /** 只有 USB 连着的安卓真机才给切（模拟器 / 附屏 / 已无线的不行） */
  readonly canSwitch: (device: DeviceRuntime) => boolean;
  readonly switchWireless: (device: DeviceRuntime) => void;
}

export function useSwitchWireless(): SwitchWirelessControl {
  const scan = useDeviceStore((state) => state.scan);
  const connect = useSessionStore((state) => state.connect);
  const disconnect = useSessionStore((state) => state.disconnect);
  const [switchingId, setSwitchingId] = useState<string | null>(null);

  const canSwitch = useCallback((device: DeviceRuntime): boolean => {
    if (!usbSerial(device)) {
      return false;
    }
    return device.status === 'connected' || device.status === 'discovered';
  }, []);

  const switchWireless = useCallback(
    (device: DeviceRuntime): void => {
      const serial = usbSerial(device);
      if (!serial) {
        return;
      }
      setSwitchingId(device.id);
      void (async () => {
        try {
          const result = await enableWireless(serial);
          if (!result.ok) {
            useToastStore.getState().push(`切换 ${device.name} 到无线失败：${result.message}`);
            return;
          }
          useToastStore
            .getState()
            .push(`已切换到无线 ${result.address}，请拔掉 USB 线`, undefined, 'success');
          if (device.status === 'connected' && result.address) {
            // adb tcpip 会重启 adbd，原会话已经断了：把投屏重新接到无线串口上
            const wirelessId = `android:${result.address}`;
            const wirelessUri = `Android:///?serial=${encodeURIComponent(result.address)}`;
            await disconnect(device.id);
            await connect(wirelessId, wirelessUri);
          }
          await scan();
        } catch (error) {
          useToastStore
            .getState()
            .push(
              `切换 ${device.name} 到无线失败：${error instanceof Error ? error.message : String(error)}`,
            );
        } finally {
          setSwitchingId(null);
        }
      })();
    },
    [connect, disconnect, scan],
  );

  return { switchingId, canSwitch, switchWireless };
}
