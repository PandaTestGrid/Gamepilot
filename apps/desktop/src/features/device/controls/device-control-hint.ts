/** Shared wording for the device navigation controls' status hint. */
export interface DeviceControlHint {
  readonly text: string;
  readonly pending: boolean;
}

export function deviceControlHint(ready: boolean, controlMode: boolean, deviceName: string): DeviceControlHint {
  if (!ready) return { text: `${deviceName} 未连接 · 先连设备`, pending: true };
  return {
    text: controlMode ? '点画面=轻触 · 拖拽=滑动' : '控制已关：画面只用于框选/点选',
    pending: false,
  };
}
