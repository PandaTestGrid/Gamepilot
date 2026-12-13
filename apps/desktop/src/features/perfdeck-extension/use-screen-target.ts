import { useEffect, useState } from 'react';

import { windowList, type WindowInfo } from '@/lib/rpc/devices';
import { useDeviceStore } from '@/stores/device.store';
import type { DeviceRuntime } from '@/types';

export interface ScreenTarget {
  /** 已连接（有画面）的设备；状态为 discovered/idle 时不算。 */
  readonly device: DeviceRuntime | null;
  /** Windows 本机窗口：带进程名和 PID，可作为 HappyPerf PC 采集目标。 */
  readonly window: WindowInfo | null;
}

/** 性能面板跟随画面当前设备；不再维护自己的设备/模式选择。 */
export function useScreenTarget(): ScreenTarget {
  const activeId = useDeviceStore((state) => state.activeId);
  const devices = useDeviceStore((state) => state.devices);
  const device = devices.find((item) => item.id === activeId) ?? null;
  const [window, setWindow] = useState<WindowInfo | null>(null);
  const deviceId = device?.id;
  const kind = device?.kind;

  useEffect(() => {
    if (kind !== 'windows' || !deviceId?.startsWith('windows:')) return;
    let active = true;
    void windowList()
      .then((result) => {
        if (!active) return;
        setWindow(result.windows.find((item) => item.deviceId === deviceId) ?? null);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [deviceId, kind]);

  return { device, window: window && window.deviceId === deviceId ? window : null };
}
