import { Monitor, MonitorOff } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';

import { AndroidActionButton } from './AndroidActionButton';
import { setAndroidScreenPower } from '@/lib/rpc/devices';
import { useSessionStore } from '@/stores/session.store';
import type { DeviceKind } from '@/types';

/** Physical screen controls are Android-only, distinct from the lock/power key. */
export function AndroidScreenPower({ deviceId, kind, menu = false }: {
  deviceId: string;
  kind: DeviceKind;
  menu?: boolean;
}): ReactNode {
  const ready = useSessionStore((state) => Boolean(state.ready[deviceId]));
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [screenOff, setScreenOff] = useState(false);
  if (kind !== 'android' && kind !== 'emulator') return null;
  const change = async (on: boolean): Promise<void> => {
    if (busyRef.current || !ready) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await setAndroidScreenPower(deviceId, on);
      setScreenOff(!on);
    } catch (error) {
      useSessionStore.setState({ error: `手机屏幕操作失败：${String(error)}` });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  return (
    <AndroidActionButton menu={menu}
      label={screenOff ? '点亮手机屏幕' : '关闭手机屏幕'}
      title={!ready ? '设备未连接' : screenOff ? '点亮手机屏幕' : '关闭手机屏幕，保持投屏'}
      disabled={!ready || busy}
      onClick={() => void change(screenOff)}
    >
      {screenOff ? <Monitor className="size-3" /> : <MonitorOff className="size-3" />}
    </AndroidActionButton>
  );
}
