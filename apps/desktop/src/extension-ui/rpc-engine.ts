function bridge(): { invoke: (method: string, params?: Record<string, unknown>) => Promise<unknown> } {
  const value = (window as unknown as {
    gamepilot?: { invoke: (method: string, params?: Record<string, unknown>) => Promise<unknown> };
  }).gamepilot;
  if (!value) throw new Error('扩展宿主桥不可用');
  return value;
}

export function engineCall<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  return bridge().invoke('engine.call', { method, params }) as Promise<T>;
}

export function startAndroidApp(deviceId: string, packageName: string): Promise<{ ok: boolean }> {
  return engineCall('device.app.start', { deviceId, packageName });
}

export function listAndroidApps(deviceId: string): Promise<{ apps: { packageName: string; name?: string }[] }> {
  return engineCall('device.apps', { deviceId });
}

export function listDeviceApps(deviceId: string): Promise<{ apps: { packageName: string; name?: string }[] }> {
  return engineCall('device.apps', { deviceId });
}

export interface WindowInfo {
  readonly deviceId: string;
  readonly app: string;
  readonly title: string;
  readonly process?: string;
  readonly pid?: number;
  readonly [key: string]: unknown;
}

export function windowList(): Promise<{ windows: WindowInfo[] }> {
  return engineCall('window.list', {});
}
