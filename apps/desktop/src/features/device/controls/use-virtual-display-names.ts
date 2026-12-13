import { useEffect } from 'react';
import { androidAddress } from '@/lib/device/emulator-displays';
import { listAndroidApps, type AndroidApp } from '@/lib/rpc/android';
import { useDeviceStore } from '@/stores/device.store';

/** Resolve labels once per physical-device session, including existing virtual tabs. */
export function useVirtualDisplayNames(sourceId: string | undefined, serial: string | undefined, virtualIds: string): void {
  useEffect(() => {
    if (!serial) return;
    let alive = true;
    const apply = (names: ReadonlyMap<string, string>): void => {
      if (!alive) return;
      useDeviceStore.setState((state) => {
        let changed = false;
        const devices = state.devices.map((device) => {
          if (androidAddress(device.uri)?.serial !== serial) return device;
          const uri = new URL(device.uri);
          if (!uri.searchParams.has('virtual')) return device;
          const packageName = uri.searchParams.get('start_app');
          if (!packageName) return device;
          const name = names.get(packageName) || (device.name && device.name !== device.id && !device.name.startsWith('虚拟屏') ? device.name : packageName);
          if (device.name === name) return device;
          changed = true;
          return { ...device, name };
        });
        return changed ? { devices } : state;
      });
    };
    apply(new Map());
    if (sourceId) void listAndroidApps(sourceId).then((result) => {
      if (Array.isArray(result.apps)) apply(new Map(result.apps.map((app: AndroidApp) => [app.packageName, app.name?.trim() || app.packageName])));
    }).catch(() => { /* Package fallback remains available when enumeration fails. */ });
    return () => { alive = false; };
  }, [sourceId, serial, virtualIds]);
}
