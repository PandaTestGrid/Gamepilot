/** Installed app discovery for connected Android and iOS devices. */
import { rpc } from './transport';

export interface DeviceApp {
  /** Android package name or iOS Bundle ID (wire-compatible field). */
  readonly packageName: string;
  readonly name?: string;
}

export function listDeviceApps(deviceId: string): Promise<{ apps: readonly DeviceApp[] }> {
  return rpc('device.apps', { deviceId });
}
