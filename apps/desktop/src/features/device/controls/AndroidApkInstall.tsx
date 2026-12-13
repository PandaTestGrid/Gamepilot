import { Download, Loader2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AndroidActionButton } from './AndroidActionButton';
import { installAndroidApk } from '@/lib/rpc/android';
import { pickFileResult } from '@/lib/window/native-dialog';
import { useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';
import { useToastStore } from '@/stores/toast.store';
import type { DeviceKind } from '@/types';

type DropPayload = { type: string; paths?: readonly string[]; position?: { x: number; y: number } };
/** Native drops carry real filesystem paths; DOM File objects do not. */
export function AndroidApkInstall({ deviceId, deviceName, kind, menu = false }: {
  deviceId: string; deviceName: string; kind: DeviceKind; menu?: boolean;
}): ReactNode {
  const ready = useSessionStore((state) => Boolean(state.ready[deviceId]));
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const android = kind === 'android' || kind === 'emulator';
  const latest = useRef({ ready, deviceId, deviceName });
  useEffect(() => { latest.current = { ready, deviceId, deviceName }; }, [ready, deviceId, deviceName]);
  const install = async (paths: readonly string[], target = latest.current): Promise<void> => {
    if (locked.current || !target.ready) return;
    if (paths.length !== 1 || !paths[0]?.toLowerCase().endsWith('.apk')) {
      useToastStore.getState().push('请选择一个 APK 文件');
      return;
    }
    locked.current = true;
    setBusy(true);
    try {
      await installAndroidApk(target.deviceId, paths[0]);
      useToastStore.getState().push(`${target.deviceName}：APK 安装完成`, undefined, 'success');
    } catch (error) {
      useToastStore.getState().push(`${target.deviceName}：APK 安装失败，${String(error)}`);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  const installRef = useRef(install);
  useEffect(() => { installRef.current = install; });
  useEffect(() => {
    if (!android) return;
    let alive = true;
    let stop: (() => void) | undefined;
    void import('@tauri-apps/api/webview').then(async (module) => {
      const unlisten = await module.getCurrentWebview().onDragDropEvent((event) => {
        const payload = event.payload as DropPayload;
        if (payload.type !== 'drop' || !payload.position) return;
        const scale = window.devicePixelRatio || 1;
        const node = document.elementFromPoint(payload.position.x / scale, payload.position.y / scale);
        // The drop target, not global active selection, determines which Android receives the APK.
        const droppedId = node?.closest('[data-screen-device]')?.getAttribute('data-screen-device');
        const target = useDeviceStore.getState().devices.find((device) => device.id === droppedId);
        if (!target || (target.kind !== 'android' && target.kind !== 'emulator')) return;
        void installRef.current(payload.paths ?? [], {
          deviceId: target.id, deviceName: target.name, ready: Boolean(useSessionStore.getState().ready[target.id]),
        });
      });
      if (alive) stop = unlisten;
      else unlisten();
    }).catch(() => { /* Browser-only preview has no native file paths. */ });
    return () => { alive = false; stop?.(); };
  }, [android]);
  if (!android) return null;
  const choose = async (): Promise<void> => {
    const targetId = deviceId;
    const picked = await pickFileResult(`安装 APK · ${deviceName}`, ['apk']);
    if (picked.kind === 'unavailable') useToastStore.getState().push(`无法选择 APK：${picked.reason}`);
    if (picked.kind === 'picked' && latest.current.deviceId === targetId) await install([picked.path]);
  };
  return <AndroidActionButton menu={menu} label="安装 APK" title={busy ? `${deviceName}：正在安装 APK…` : ready ? `安装 APK · ${deviceName}` : '设备未连接'} disabled={!ready || busy} onClick={() => void choose()}>
    {busy ? <Loader2 className="size-3 animate-spin" /> : <Download className="size-3" />}
  </AndroidActionButton>;
}
