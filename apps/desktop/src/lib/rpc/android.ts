/** Android-only utilities. Never route these actions to other platforms. */
import { rpc } from './transport';

export interface AndroidApp {
  readonly packageName: string;
  readonly name?: string;
}
export function listAndroidApps(deviceId: string): Promise<{ apps: readonly AndroidApp[] }> {
  return rpc('device.apps', { deviceId });
}
export interface VirtualDisplayOptions {
  readonly deviceId: string;
  readonly width: number;
  readonly height: number;
  readonly dpi: number;
  readonly packageName: string;
}
export function createVirtualDisplay(options: VirtualDisplayOptions): Promise<{ deviceId: string; uri: string }> {
  return rpc('device.virtualDisplay.create', { ...options });
}
export function getAndroidShowTouches(deviceId: string): Promise<{ enabled: boolean }> {
  return rpc('device.showTouches.get', { deviceId });
}
export function setAndroidShowTouches(deviceId: string, enabled: boolean): Promise<{ ok: boolean; enabled: boolean }> {
  return rpc('device.showTouches.set', { deviceId, enabled });
}
export function startAndroidApp(deviceId: string, packageName: string): Promise<{ ok: boolean }> {
  return rpc('device.app.start', { deviceId, packageName });
}
export function installAndroidApk(deviceId: string, path: string): Promise<{ ok: boolean }> {
  return rpc('device.apk.install', { deviceId, path });
}
